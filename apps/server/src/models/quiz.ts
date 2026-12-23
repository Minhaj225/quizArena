import type { Question } from '@quizarena/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

// Questions carry their own client-generated `id`, so Mongoose must add neither _id nor its
// virtual `id`. Contents are validated by QuestionSchema (zod) before they get here.
const embedded = { _id: false, id: false } as const;

export const questionSchema = new Schema<Question>(
  {
    id: { type: String, required: true },
    type: { type: String, enum: ['single', 'multi', 'tf'], required: true },
    text: { type: String, default: '' },
    options: [
      new Schema(
        { id: { type: String, required: true }, text: { type: String, default: '' } },
        embedded,
      ),
    ],
    correctOptionIds: [String],
    timeLimitSec: { type: Number, required: true },
    points: { type: Number, required: true },
    imageUrl: String,
  },
  embedded,
);

const quizSchema = new Schema(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, default: '' },
    description: { type: String, default: '' },
    /** 'published' always means complete: an edit that breaks the quiz makes it a draft again. */
    status: { type: String, enum: ['draft', 'published'] as const, default: 'draft' },
    questions: [questionSchema],
  },
  // Every save checks __v, so a publish cannot approve questions that just changed.
  { timestamps: true, optimisticConcurrency: true },
);
quizSchema.index({ ownerId: 1, updatedAt: -1 });

export type Quiz = InferSchemaType<typeof quizSchema>;
export const QuizModel = model('Quiz', quizSchema);
