import type { HostSnapshot, PlayerSnapshot, PublicQuestion } from '@quizarena/shared';

export const GAME = 'a'.repeat(24);
export const CODE = '123456';

export const publicQuestion = (over: Partial<PublicQuestion> = {}): PublicQuestion => ({
  qIndex: 0,
  total: 3,
  type: 'single',
  text: 'Capital of France?',
  options: [
    { id: 'a', text: 'Paris' },
    { id: 'b', text: 'Rome' },
    { id: 'c', text: 'Oslo' },
  ],
  points: 1000,
  startsAt: Date.now() - 1000,
  endsAt: Date.now() + 19_000,
  ...over,
});

const base = () => ({
  gameId: GAME,
  code: CODE,
  title: 'Capitals',
  phase: 'LOBBY' as const,
  locked: false,
  hostConnected: true,
  playerCount: 1,
  qIndex: -1,
  total: 3,
  question: null,
  reveal: null,
  top: [],
  podium: null,
  serverNow: Date.now(),
});

export const playerSnapshot = (
  over: Partial<PlayerSnapshot> = {},
  me: Partial<PlayerSnapshot['me']> = {},
): PlayerSnapshot => ({
  ...base(),
  ...over,
  me: {
    id: 'p1',
    nickname: 'Ana',
    score: 0,
    rank: 1,
    streak: 0,
    canAnswer: true,
    answer: null,
    result: null,
    ...me,
  },
});

export const hostSnapshot = (over: Partial<HostSnapshot> = {}): HostSnapshot => ({
  ...base(),
  players: [{ id: 'p1', nickname: 'Ana', connected: true }],
  answered: 0,
  expected: 0,
  ...over,
});

/** The snapshot fields of a running or revealed question. */
export const asking = (over: Partial<PublicQuestion> = {}) => {
  const question = publicQuestion(over);
  return { phase: 'QUESTION' as const, qIndex: question.qIndex, question };
};
export const reveal = (qIndex = 0) => ({
  qIndex,
  correctOptionIds: ['a'],
  distribution: { a: 3, b: 1, c: 0 },
  revealAt: Date.now(),
});
export const result = (over: object = {}) => ({
  qIndex: 0,
  correct: true,
  points: 900,
  totalScore: 900,
  rank: 2,
  streak: 1,
  ...over,
});
