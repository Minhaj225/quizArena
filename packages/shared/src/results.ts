import type { Question } from './quiz.js';

/** 'aborted': the host ended the game before the last question. */
export type GameStatus = 'ended' | 'aborted';

export type QuestionStats = {
  qIndex: number;
  /** Players who could answer: not those who joined later or were removed. */
  eligible: number;
  answered: number;
  correct: number;
  /** Over all given answers, right or wrong. */
  avgResponseMs: number | null;
  /** Option id → number of answers. */
  distribution: Record<string, number>;
};

export type GameSummaryDto = {
  id: string;
  title: string;
  status: GameStatus;
  startedAt: string;
  endedAt: string;
  playerCount: number;
  /** Questions that were asked. */
  questionCount: number;
};

export type ResultRow = {
  id: string;
  rank: number;
  nickname: string;
  score: number;
  correctCount: number;
};

export type GameResultsDto = GameSummaryDto & {
  code: string;
  /** Questions in the quiz, asked or not. */
  totalQuestions: number;
  /** Correct answers ÷ players who could answer, so no answer counts as wrong. */
  accuracy: number | null;
  avgResponseMs: number | null;
  hardestQIndex: number | null;
  questions: (QuestionStats & { question: Question; accuracy: number | null })[];
  /** Best rank first. */
  players: ResultRow[];
  emailEnabled: boolean;
};

/** A game that has only just ended is not in the database yet. */
export type GameResultsResponse =
  { state: 'live' | 'saving' } | { state: 'saved'; results: GameResultsDto };

const NOTHING = '–';

export const shareOf = (part: number, whole: number): number | null =>
  whole === 0 ? null : part / whole;

/** "100%" and "0%" are only shown when they are literally true. */
export function formatPercent(share: number | null): string {
  if (share === null) return NOTHING;
  const percent = Math.round(share * 100);
  if (share > 0 && share < 1) return `${Math.min(99, Math.max(1, percent))}%`;
  return `${percent}%`;
}

export const formatSeconds = (ms: number | null): string =>
  ms === null ? NOTHING : `${(ms / 1000).toFixed(1)} s`;

/** `endedAt` is an ISO date. */
export const resultsFileName = (code: string, endedAt: string): string =>
  `quizarena-${code}-${endedAt.slice(0, 10)}.csv`;
