import { z } from 'zod';
import { QUIZ_LIMITS, type Question, type QuestionType } from './quiz.js';

export const GAME_LIMITS = {
  players: 600,
  nicknameMin: 2,
  nicknameMax: 20,
  /** "Get ready" time between showing a question and accepting answers. */
  countdownMs: 3000,
  top: 10,
  podium: 3,
} as const;

export type GamePhase = 'LOBBY' | 'QUESTION' | 'REVEAL' | 'ENDED';
export type GamePosition = { phase: GamePhase; qIndex: number };

/** How far a game has come. Tells a late or repeated message from news. */
function progressOf({ phase, qIndex }: GamePosition): number {
  if (phase === 'LOBBY') return -1;
  if (phase === 'ENDED') return Infinity;
  return qIndex * 2 + (phase === 'REVEAL' ? 1 : 0);
}

export const isNewer = (a: GamePosition, b: GamePosition): boolean => progressOf(a) > progressOf(b);

export type RankedPlayer = { rank: number; nickname: string; score: number };

/** A question as players may see it: without the correct answer. */
export type PublicQuestion = {
  qIndex: number;
  total: number;
  type: QuestionType;
  text: string;
  options: Question['options'];
  points: number;
  startsAt: number;
  endsAt: number;
};

export type Reveal = {
  qIndex: number;
  correctOptionIds: string[];
  /** Option id → number of answers. Options nobody chose are 0. */
  distribution: Record<string, number>;
  revealAt: number;
};

export type PlayerResult = {
  qIndex: number;
  correct: boolean;
  points: number;
  totalScore: number;
  rank: number;
  streak: number;
};

export type LobbyPlayer = { id: string; nickname: string; connected: boolean };

/** Everything a client needs to draw the current state, for example after a reconnect. */
type SnapshotBase = GamePosition & {
  gameId: string;
  code: string;
  title: string;
  locked: boolean;
  hostConnected: boolean;
  playerCount: number;
  total: number;
  /** Present during QUESTION and REVEAL. */
  question: PublicQuestion | null;
  /** Present during REVEAL. */
  reveal: Reveal | null;
  top: RankedPlayer[];
  /** Present once the game has ended. */
  podium: RankedPlayer[] | null;
  serverNow: number;
};

export type PlayerSnapshot = SnapshotBase & {
  me: {
    id: string;
    nickname: string;
    score: number;
    rank: number;
    streak: number;
    /** False for the question that was running when this player joined. */
    canAnswer: boolean;
    /** This player's answer to the current question. */
    answer: string[] | null;
    result: PlayerResult | null;
  };
};

export type HostSnapshot = SnapshotBase & {
  players: LobbyPlayer[];
  answered: number;
  /** How many players can answer the current question. */
  expected: number;
};

export type RoomInfo = { exists: boolean; locked: boolean; phase: GamePhase | null };
export type CreatedGame = { gameId: string; code: string };
export type HostRole = 'control' | 'projector';

const objectId = z.string().regex(/^[a-f0-9]{24}$/, 'Invalid id');
const code = z.string().regex(/^\d{6}$/, 'A game code has 6 digits');
const playerId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid player');
const qIndex = z
  .number()
  .int()
  .min(0)
  .max(QUIZ_LIMITS.questions - 1);
/** Stays the same when a client repeats a request, so that the server can recognise it. */
const clientMsgId = z.uuid();

export const CreateGameSchema = z.object({ quizId: z.string().max(64) });

export const JoinSchema = z.object({
  code,
  // The server decides what a valid nickname is, and says so with its own error code.
  nickname: z.string().max(200),
  clientMsgId,
});
export const RejoinSchema = z.object({ code, playerId, rejoinToken: z.string().min(1).max(100) });
export const AnswerSchema = z.object({
  gameId: objectId,
  qIndex,
  optionIds: z
    .array(z.string().regex(/^[A-Za-z0-9_-]{1,36}$/))
    .min(1)
    .max(4)
    .refine((ids) => new Set(ids).size === ids.length, 'Options must be different'),
  clientMsgId,
});

export const GameRefSchema = z.object({ gameId: objectId });
export const AttachSchema = GameRefSchema.extend({ role: z.enum(['control', 'projector']) });
export const LockSchema = GameRefSchema.extend({ locked: z.boolean() });
export const KickSchema = GameRefSchema.extend({ playerId });
export const QuestionRefSchema = GameRefSchema.extend({ qIndex });

export type JoinPayload = z.infer<typeof JoinSchema>;
export type RejoinPayload = z.infer<typeof RejoinSchema>;
export type AnswerPayload = z.infer<typeof AnswerSchema>;
