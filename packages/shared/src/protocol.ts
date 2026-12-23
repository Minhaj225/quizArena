import { z } from 'zod';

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
  PROTOCOL_MISMATCH: 'PROTOCOL_MISMATCH',
  INTERNAL: 'INTERNAL',
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export type Ack<T> = { ok: true; data: T } | { ok: false; code: ErrorCode; message: string };

export const HandshakeAuthSchema = z.object({ v: z.number().int() });

// z.number() in zod 4 already rejects NaN and ±Infinity.
export const TimeSyncRequestSchema = z.object({ t0: z.number() });

export type TimeSyncResponse = { serverNow: number; instance: string };

export interface PlayClientToServerEvents {
  'time:sync': (payload: { t0: number }, ack: (res: Ack<TimeSyncResponse>) => void) => void;
}

// Grows in Phase 3.
export type PlayServerToClientEvents = Record<never, never>;

export const NAMESPACES = { play: '/play', host: '/host' } as const;
