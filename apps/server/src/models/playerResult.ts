import { model, Schema, type InferSchemaType } from 'mongoose';
import type { PlayerAnswer } from '../game/results.js';

const answerSchema = new Schema<PlayerAnswer>(
  {
    qIndex: { type: Number, required: true },
    optionIds: { type: [String], required: true },
    correct: { type: Boolean, required: true },
    responseMs: { type: Number, default: null },
    points: { type: Number, required: true },
  },
  { _id: false },
);

const playerResultSchema = new Schema({
  /** "{gameId}:{playerId}" */
  _id: { type: String, required: true },
  gameId: { type: Schema.Types.ObjectId, ref: 'GameSession', required: true },
  playerId: { type: String, required: true },
  nickname: { type: String, required: true },
  fromQ: { type: Number, required: true },
  finalScore: { type: Number, required: true },
  rank: { type: Number, required: true },
  correctCount: { type: Number, required: true },
  answers: [answerSchema],
});
playerResultSchema.index({ gameId: 1, rank: 1 });

export type StoredPlayer = InferSchemaType<typeof playerResultSchema>;
export const PlayerResultModel = model('PlayerResult', playerResultSchema);
