import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { computeScore, POINTS, type Question } from '@quizarena/shared';
import { pino } from 'pino';
import { afterAll, expect, it } from 'vitest';
import { createGameStore } from '../src/game/gameStore.js';
import { createRedis } from '../src/infra/redis.js';
import { TEST_REDIS_URL } from './helpers/startInstance.js';

const redis = createRedis(TEST_REDIS_URL, undefined, pino({ level: 'silent' }));
afterAll(() => redis.disconnect());

let time = 0;
const store = createGameStore(redis, { now: () => time, group: `test-parity-${process.pid}` });

/** One player's random game of 50 questions; returns how many answers were compared. */
async function playRandomGame(): Promise<number> {
  const gameId = randomBytes(12).toString('hex');
  const questions = Array.from({ length: 50 }, (_, i): Question => ({
    id: `q${i}`,
    type: 'single',
    text: '?',
    options: ['a', 'b'].map((id) => ({ id, text: id })),
    correctOptionIds: ['a'],
    timeLimitSec: randomInt(5, 121),
    points: POINTS[randomInt(POINTS.length)] ?? 0,
  }));
  time = 1_800_000_000_000;
  await store.create({ gameId, hostId: 'h', quizId: 'q', quiz: { title: 't', questions } });
  const joined = await store.join({
    gameId,
    nickname: 'Ana',
    tokenHash: 'x',
    clientMsgId: randomUUID(),
  });
  if (!joined.ok) throw new Error(joined.code);
  await store.start(gameId);
  let total = 0;
  let streak = 0;
  for (const [qIndex, { points, timeLimitSec }] of questions.entries()) {
    const timeLimitMs = timeLimitSec * 1000;
    const responseMs = randomInt(0, timeLimitMs + 1);
    const correct = randomInt(5) > 0;
    const state = await store.state(gameId);
    time = (state?.startsAt ?? 0) + responseMs;
    await store.submit({
      gameId,
      playerId: joined.playerId,
      qIndex,
      optionIds: [correct ? 'a' : 'b'],
    });
    await store.close(gameId, qIndex);
    const expected = computeScore({ points, correct, responseMs, timeLimitMs, streak });
    total += expected.points;
    streak = expected.streak;
    const [entry] = await store.results(gameId, qIndex);
    expect(entry?.result).toEqual({
      qIndex,
      correct,
      points: expected.points,
      streak,
      totalScore: total,
      rank: 1,
    });
    await store.next(gameId, qIndex);
  }
  return questions.length;
}

it('the Lua script scores like computeScore', async () => {
  let compared = 0;
  // One after another, because the games share the fake clock.
  while (compared < 2000) compared += await playRandomGame();
}, 30_000);
