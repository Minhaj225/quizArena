import type { PlayerRecord, Recording } from '../src/recording.js';

const T = 1_800_000_000_000;
export const START = [T + 3000, T + 20_000];

const player = (n: number, over: Partial<PlayerRecord> = {}): PlayerRecord => ({
  nickname: `Player ${n}`,
  playerId: `p${n}`,
  joinError: null,
  rttMs: 2,
  offsetMs: 0,
  disconnects: 0,
  finalScore: 0,
  ended: true,
  shows: [],
  leaderboards: [],
  answers: [],
  ...over,
});

/** Three players and two questions, with round numbers to check by hand. */
export function recording(): Recording {
  const questions = START.map((startsAt, qIndex) => ({
    ...{ qIndex, startsAt, endsAt: startsAt + 10_000, revealAt: startsAt + 10_005 },
  }));
  const [q0, q1] = questions as [(typeof questions)[0], (typeof questions)[0]];
  /** `show`: ms after the first player got the question. `fan`: ms after the reveal. */
  const of = (n: number, show: number[], fan: number[], ack: number[], score: number, offset = 0) =>
    player(n, {
      offsetMs: offset,
      finalScore: score,
      shows: [q0, q1].map((q, i) => ({
        qIndex: i,
        at: q.startsAt - 2990 + (show[i] as number) - offset,
      })),
      leaderboards: [q0, q1].map((q, i) => ({
        ...{ qIndex: i, revealAt: q.revealAt, at: q.revealAt + (fan[i] as number) - offset },
      })),
      answers: ack.map((ackMs, qIndex) => ({
        ...{ qIndex, ackMs, code: 'OK' as const, interrupted: false },
      })),
    });
  return {
    gameId: 'a1'.repeat(12),
    target: 'http://localhost:8080',
    startedAt: new Date(T).toISOString(),
    requested: 3,
    questions,
    players: [
      of(1, [0, 0], [10, 40], [5, 30], 1500),
      of(2, [4, 9], [20, 50], [10, 20], 700),
      of(3, [2, 1], [30, 60], [15, 25], 0),
    ],
    latecomer: player(0, {
      nickname: 'Latecomer',
      answers: [0, 1].map((qIndex) => ({
        ...{ qIndex, ackMs: 3, code: 'WINDOW_CLOSED' as const, interrupted: false },
      })),
    }),
    saved: [
      { id: 'p1', score: 1500 },
      { id: 'p2', score: 700 },
      { id: 'p3', score: 0 },
      { id: 'p0', score: 0 },
    ],
    loaderLagP99Ms: 1,
  };
}
