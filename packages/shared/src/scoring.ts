export type ScoreInput = {
  /** What the question is worth. */
  points: number;
  correct: boolean;
  responseMs: number;
  timeLimitMs: number;
  /** Correct answers in a row before this one. */
  streak: number;
};

/**
 * Speed counts for half of the points, and each further correct answer in a row adds 10%, up to 50%.
 * The Lua submit script repeats this formula; a test compares the two.
 */
export function computeScore(input: ScoreInput): { points: number; streak: number } {
  if (!input.correct) return { points: 0, streak: 0 };
  const base = Math.round(input.points * (1 - input.responseMs / input.timeLimitMs / 2));
  const bonus = Math.round(base * Math.min(input.streak, 5) * 0.1);
  return { points: base + bonus, streak: input.streak + 1 };
}

const POINT = 1e9;
const MAX_MS = POINT - 1;

/** One sortable number: more points first, then less time spent on correct answers. */
export function leaderboardScore(totalPoints: number, cumCorrectMs: number): number {
  return totalPoints * POINT + (MAX_MS - Math.min(cumCorrectMs, MAX_MS));
}

export const pointsOf = (score: number): number => Math.floor(score / POINT);
