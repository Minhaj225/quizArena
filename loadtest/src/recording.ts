import type { ErrorCode } from '@quizarena/shared';

/** What one player saw. All times are `Date.now()` of the load generator, in ms. */
export type PlayerRecord = {
  nickname: string;
  playerId: string | null;
  joinError: string | null;
  rttMs: number;
  /** Server clock − our clock, measured like in the app: the best of five `time:sync` rounds. */
  offsetMs: number;
  disconnects: number;
  /** The score this player was shown last. */
  finalScore: number | null;
  ended: boolean;
  /** When each `question:show` arrived. */
  shows: { qIndex: number; at: number }[];
  /** When each `leaderboard:update` arrived. `revealAt` is server time. */
  leaderboards: { qIndex: number; revealAt: number; at: number }[];
  answers: AnswerRecord[];
};

export type AnswerRecord = {
  qIndex: number;
  /** From the first attempt to the ack. Null when no ack ever came. */
  ackMs: number | null;
  /** NOT_SENT: its time came after the end of the question. TIMEOUT: no ack ever came. */
  code: 'OK' | 'DUPLICATE' | 'TIMEOUT' | 'NOT_SENT' | ErrorCode;
  /** The connection was down for part of that time. */
  interrupted: boolean;
};

/** Server times, as announced to every client. */
export type QuestionTimes = { qIndex: number; startsAt: number; endsAt: number; revealAt: number };

/** Everything one run knows. The verifier compares it with what the server stored. */
export type Recording = {
  gameId: string;
  target: string;
  startedAt: string;
  requested: number;
  questions: QuestionTimes[];
  players: PlayerRecord[];
  /** Answers every question just after its end, and has to be refused each time. */
  latecomer: PlayerRecord;
  /** The results in MongoDB, as the host sees them. */
  saved: { id: string; score: number }[];
  /** How late the load generator itself was in the slowest 1% of moments. */
  loaderLagP99Ms: number;
};
