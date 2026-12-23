import { describe, expect, it } from 'vitest';
import {
  AnswerSchema,
  AttachSchema,
  isNewer,
  JoinSchema,
  QuestionRefSchema,
  RejoinSchema,
  type GamePhase,
} from '../src/index.js';

const gameId = 'a'.repeat(24);
const clientMsgId = '3f2b1c9e-8f43-4c1e-9d57-0a4f5f0f3f11';

describe('isNewer', () => {
  const order: { phase: GamePhase; qIndex: number }[] = [
    { phase: 'LOBBY', qIndex: -1 },
    { phase: 'QUESTION', qIndex: 0 },
    { phase: 'REVEAL', qIndex: 0 },
    { phase: 'QUESTION', qIndex: 1 },
    { phase: 'REVEAL', qIndex: 1 },
    { phase: 'ENDED', qIndex: 0 },
  ];

  it('follows the course of a game', () => {
    order.forEach((a, i) =>
      order.forEach((b, j) => {
        expect(isNewer(a, b), `${a.phase}${a.qIndex} vs ${b.phase}${b.qIndex}`).toBe(i > j);
      }),
    );
  });
});

describe('payload schemas', () => {
  it('accepts valid payloads', () => {
    expect(JoinSchema.safeParse({ code: '012345', nickname: 'Ana', clientMsgId }).success).toBe(
      true,
    );
    const answer = { gameId, qIndex: 0, optionIds: ['a', 'b'], clientMsgId };
    expect(AnswerSchema.safeParse(answer).success).toBe(true);
  });

  it.each([
    ['a 5-digit code', JoinSchema, { code: '12345', nickname: 'Ana', clientMsgId }],
    ['an endless nickname', JoinSchema, { code: '123456', nickname: 'x'.repeat(500), clientMsgId }],
    ['repeated options', AnswerSchema, { gameId, qIndex: 0, optionIds: ['a', 'a'], clientMsgId }],
    ['an empty answer', AnswerSchema, { gameId, qIndex: 0, optionIds: [], clientMsgId }],
    ['a comma in an option', AnswerSchema, { gameId, qIndex: 0, optionIds: ['a,b'], clientMsgId }],
    ['a negative question', AnswerSchema, { gameId, qIndex: -1, optionIds: ['a'], clientMsgId }],
    ['an unknown role', AttachSchema, { gameId, role: 'admin' }],
    ['a malformed game id', AttachSchema, { gameId: 'g:*', role: 'control' }],
    ['a missing token', RejoinSchema, { code: '123456', playerId: 'p' }],
  ])('rejects %s', (_name, schema, payload) => {
    expect(schema.safeParse(payload).success).toBe(false);
  });
});

describe('question numbers', () => {
  it('cannot be higher than a quiz can have', () => {
    expect(QuestionRefSchema.safeParse({ gameId, qIndex: 49 }).success).toBe(true);
    expect(QuestionRefSchema.safeParse({ gameId, qIndex: 50 }).success).toBe(false);
    const answer = { gameId, optionIds: ['a'], clientMsgId };
    expect(AnswerSchema.safeParse({ ...answer, qIndex: 50_000_000 }).success).toBe(false);
  });
});
