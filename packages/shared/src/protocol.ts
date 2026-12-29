import { z } from 'zod';
import type {
  AnswerPayload,
  GameRefSchema,
  HostRole,
  HostSnapshot,
  JoinPayload,
  LobbyPlayer,
  PlayerResult,
  PlayerSnapshot,
  PublicQuestion,
  RankedPlayer,
  RejoinPayload,
  Reveal,
} from './game.js';

export const PROTOCOL_VERSION = 1;

export const ErrorCode = {
  BAD_REQUEST: 'BAD_REQUEST',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  EMAIL_TAKEN: 'EMAIL_TAKEN',
  CONFLICT: 'CONFLICT',
  QUIZ_INCOMPLETE: 'QUIZ_INCOMPLETE',
  RATE_LIMITED: 'RATE_LIMITED',
  ROOM_LOCKED: 'ROOM_LOCKED',
  ROOM_FULL: 'ROOM_FULL',
  NICKNAME_TAKEN: 'NICKNAME_TAKEN',
  NICKNAME_REJECTED: 'NICKNAME_REJECTED',
  WINDOW_CLOSED: 'WINDOW_CLOSED',
  NOT_STARTED: 'NOT_STARTED',
  KICKED: 'KICKED',
  PROTOCOL_MISMATCH: 'PROTOCOL_MISMATCH',
  INTERNAL: 'INTERNAL',
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export type Ack<T> = { ok: true; data: T } | { ok: false; code: ErrorCode; message: string };

export const HandshakeAuthSchema = z.object({
  v: z.number().int(),
  /** Lifts the join limit during a load test. Not a header, because proxies log those. */
  bypass: z.string().max(200).optional(),
});

// z.number() in zod 4 already rejects NaN and ±Infinity.
export const TimeSyncRequestSchema = z.object({ t0: z.number() });

export type TimeSyncResponse = { serverNow: number; instance: string };

type Request<Payload, Data> = (payload: Payload, ack: (res: Ack<Data>) => void) => void;
type Empty = Record<never, never>;
type GameRef = z.infer<typeof GameRefSchema>;

type CommonClientEvents = { 'time:sync': Request<{ t0: number }, TimeSyncResponse> };

export type PlayClientToServerEvents = CommonClientEvents & {
  'player:join': Request<
    JoinPayload,
    { gameId: string; playerId: string; rejoinToken: string; snapshot: PlayerSnapshot }
  >;
  'player:rejoin': Request<RejoinPayload, { snapshot: PlayerSnapshot }>;
  'answer:submit': Request<AnswerPayload, { accepted: true; duplicate?: true }>;
};

export type HostClientToServerEvents = CommonClientEvents & {
  'host:attach': Request<GameRef & { role: HostRole }, { snapshot: HostSnapshot }>;
  'lobby:lock': Request<GameRef & { locked: boolean }, Empty>;
  'player:kick': Request<GameRef & { playerId: string }, Empty>;
  'game:start': Request<GameRef, Empty>;
  'question:close': Request<GameRef & { qIndex: number }, Empty>;
  'question:next': Request<GameRef & { qIndex: number }, Empty>;
  'game:end': Request<GameRef, Empty>;
};

export type LobbyUpdate = { count: number; locked: boolean; hostConnected: boolean };

/** Sent to everyone in a game: players, host control and projector. */
export type GameEvents = {
  'question:show': (payload: PublicQuestion & { serverNow: number }) => void;
  'question:reveal': (payload: Reveal) => void;
  'leaderboard:update': (payload: {
    qIndex: number;
    top: RankedPlayer[];
    revealAt: number;
  }) => void;
  'game:ended': (payload: { gameId: string; podium: RankedPlayer[] }) => void;
};

export type PlayServerToClientEvents = GameEvents & {
  'lobby:update': (payload: LobbyUpdate) => void;
  'player:result': (payload: PlayerResult) => void;
  'player:kicked': (payload: Empty) => void;
};

export type HostServerToClientEvents = GameEvents & {
  'lobby:update': (payload: LobbyUpdate & { players: LobbyPlayer[] }) => void;
  'question:progress': (payload: { qIndex: number; answered: number; total: number }) => void;
};

export const NAMESPACES = { play: '/play', host: '/host' } as const;
