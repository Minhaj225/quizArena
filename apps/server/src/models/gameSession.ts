import type { QuestionStats } from '@quizarena/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';
import { questionSchema } from './quiz.js';

const statsSchema = new Schema<QuestionStats>(
  {
    qIndex: { type: Number, required: true },
    eligible: { type: Number, required: true },
    answered: { type: Number, required: true },
    correct: { type: Number, required: true },
    avgResponseMs: { type: Number, default: null },
    /** Option id → number of answers. */
    distribution: { type: Object, required: true },
  },
  { _id: false },
);

/** A game that is over. Exists only once all of its PlayerResults do. */
const gameSessionSchema = new Schema({
  /** The id of the game in Redis. */
  _id: { type: Schema.Types.ObjectId, required: true },
  code: { type: String, required: true },
  quizId: { type: Schema.Types.ObjectId, ref: 'Quiz', required: true },
  hostId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  /** As it was played: the quiz itself can be edited or deleted. */
  quizSnapshot: {
    type: new Schema(
      { title: { type: String, default: '' }, questions: [questionSchema] },
      { _id: false },
    ),
    required: true,
  },
  status: { type: String, enum: ['ended', 'aborted'] as const, required: true },
  startedAt: { type: Date, required: true },
  endedAt: { type: Date, required: true },
  playerCount: { type: Number, required: true },
  questionStats: [statsSchema],
  hardestQIndex: { type: Number, default: null },
});
gameSessionSchema.index({ hostId: 1, endedAt: -1 });

export type StoredGame = InferSchemaType<typeof gameSessionSchema>;
export const GameSessionModel = model('GameSession', gameSessionSchema);
