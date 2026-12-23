import {
  shareOf,
  type GameResultsDto,
  type GameStatus,
  type GameSummaryDto,
  type Question,
  type QuestionStats,
} from '@quizarena/shared';
import { Types } from 'mongoose';
import { GameSessionModel } from '../models/gameSession.js';
import { PlayerResultModel } from '../models/playerResult.js';

const MAX_GAMES = 100;

export type SavedResults = Omit<GameResultsDto, 'emailEnabled'>;

/** The latest games of a host, newest first. */
export async function listGames(hostId: string): Promise<GameSummaryDto[]> {
  // The statistics and the quiz stay in the database; only their size and title are needed.
  const games = await GameSessionModel.aggregate<{
    _id: Types.ObjectId;
    title: string;
    status: GameStatus;
    startedAt: Date;
    endedAt: Date;
    playerCount: number;
    questionCount: number;
  }>([
    { $match: { hostId: new Types.ObjectId(hostId) } },
    { $sort: { endedAt: -1 } },
    { $limit: MAX_GAMES },
    {
      $project: {
        ...{ status: 1, startedAt: 1, endedAt: 1, playerCount: 1 },
        title: '$quizSnapshot.title',
        questionCount: { $size: '$questionStats' },
      },
    },
  ]);
  return games.map(({ _id, startedAt, endedAt, ...rest }) => ({
    id: _id.toString(),
    ...rest,
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
  }));
}

/** What the CSV needs. Null when the game is not saved, or belongs to someone else. */
export async function findSession(gameId: string, hostId: string) {
  const session = await GameSessionModel.findOne({ _id: gameId, hostId }).lean();
  if (!session) return null;
  const stats = session.questionStats as unknown as QuestionStats[];
  const questions = session.quizSnapshot.questions as unknown as Question[];
  return {
    session,
    stats,
    totalQuestions: questions.length,
    /** The questions that were asked. */
    questions: questions.slice(0, stats.length),
  };
}

/** The one source of all numbers on the results page and in the report. */
export async function readResults(gameId: string, hostId: string): Promise<SavedResults | null> {
  const found = await findSession(gameId, hostId);
  if (!found) return null;
  const { session, stats, questions, totalQuestions } = found;
  const players = await PlayerResultModel.find({ gameId }, { answers: 0 }).sort({ rank: 1 }).lean();
  const sum = (part: (q: QuestionStats) => number) => stats.reduce((n, q) => n + part(q), 0);
  const timed = stats.filter((q) => q.avgResponseMs !== null);
  return {
    id: gameId,
    title: session.quizSnapshot.title,
    code: session.code,
    status: session.status,
    startedAt: session.startedAt.toISOString(),
    endedAt: session.endedAt.toISOString(),
    playerCount: session.playerCount,
    questionCount: stats.length,
    totalQuestions,
    accuracy: shareOf(
      sum((q) => q.correct),
      sum((q) => q.eligible),
    ),
    avgResponseMs: shareOf(
      sum((q) => (q.avgResponseMs ?? 0) * q.answered),
      timed.reduce((n, q) => n + q.answered, 0),
    ),
    hardestQIndex: session.hardestQIndex ?? null,
    questions: stats.map((q, i) => ({
      ...q,
      question: questions[i] as Question,
      accuracy: shareOf(q.correct, q.eligible),
    })),
    players: players.map((player) => ({
      id: player.playerId,
      rank: player.rank,
      nickname: player.nickname,
      score: player.finalScore,
      correctCount: player.correctCount,
    })),
  };
}
