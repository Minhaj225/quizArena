import { randomBytes, randomUUID } from 'node:crypto';
import { computeScore, type PlayerResult, type Question } from '@quizarena/shared';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createGameStore } from '../src/game/gameStore.js';
import { createRedis } from '../src/infra/redis.js';
import { answer, hostOn, join, playerOn } from './helpers/gameClient.js';
import { startInstance, TEST_REDIS_URL } from './helpers/startInstance.js';

type Instance = Awaited<ReturnType<typeof startInstance>>;

const redis = createRedis(TEST_REDIS_URL, undefined, pino({ level: 'silent' }));
const group = `test-two-${randomUUID()}`;
const store = createGameStore(redis, { group });
const start = (instanceId: string) =>
  startInstance({ instanceId, redisUrl: TEST_REDIS_URL, group });
let b: Instance;
beforeAll(async () => {
  b = await start('B');
});
afterAll(async () => {
  await b?.close();
  redis.disconnect();
});

/** A replica that the test may kill. */
async function withA(run: (a: Instance) => Promise<void>): Promise<void> {
  const a = await start('A');
  let killed = false;
  try {
    await run({ ...a, kill: () => ((killed = true), a.kill()) });
  } finally {
    if (!killed) await a.close();
  }
}

const HOST = 'a1'.repeat(12);
const options = ['a', 'b', 'c'].map((id) => ({ id, text: id }));
const single: Question = {
  id: 'q1',
  type: 'single',
  text: 'One?',
  options,
  correctOptionIds: ['a'],
  timeLimitSec: 20,
  points: 1000,
};
const multi: Question = { ...single, id: 'q2', type: 'multi', correctOptionIds: ['a', 'c'] };
const tf: Question = {
  ...single,
  id: 'q3',
  type: 'tf',
  options: options.slice(0, 2),
  correctOptionIds: ['b'],
  points: 2000,
};

async function game(questions: Question[]) {
  const gameId = randomBytes(12).toString('hex');
  const quiz = { title: 'T', questions };
  const code = await store.create({ gameId, hostId: HOST, quizId: 'q', quiz });
  return { gameId, code };
}
async function attach(instance: Instance, gameId: string) {
  const host = await hostOn(instance, HOST);
  const { snapshot } = await host.get('host:attach', { gameId, role: 'control' });
  return { host, snapshot };
}
/** Skips the "get ready" time. */
const openNow = (gameId: string) =>
  redis.hset(`g:{${gameId}}:state`, 'startsAt', Date.now() - 1000);
const state = async (gameId: string) => {
  const current = await store.state(gameId);
  if (!current) throw new Error('no game');
  return current;
};

describe('a game across two replicas', () => {
  it(
    'is the same for everyone, and scores as published',
    () =>
      withA(async (a) => {
        const { gameId, code } = await game([single, multi, tf]);
        const { host } = await attach(a, gameId);
        const players = [await playerOn(a), await playerOn(b), await playerOn(b)];
        for (const [i, player] of players.entries()) await join(player, code, `Player ${i}`);
        await host.get('game:start', { gameId });

        const choices = [
          [['a'], ['a'], ['b']],
          [['c', 'a'], ['a'], ['a', 'c']],
          [['b'], ['b'], ['b']],
        ];
        const right = [
          [true, true, false],
          [true, false, true],
          [true, true, true],
        ];
        const totals = [0, 0, 0];
        const streaks = [0, 0, 0];
        for (const [qIndex, question] of [single, multi, tf].entries()) {
          await Promise.all(players.map((p) => p.saw('question:show', (q) => q.qIndex === qIndex)));
          await openNow(gameId);
          for (const [i, player] of players.entries()) {
            const ack = await answer(player, gameId, qIndex, choices[qIndex]?.[i] ?? []);
            expect(ack).toEqual({ ok: true, data: { accepted: true } });
          }
          const results = await Promise.all(
            players.map((p) => p.saw('player:result', (r: PlayerResult) => r.qIndex === qIndex)),
          );
          const { startsAt, endsAt } = await state(gameId);
          for (const [i, result] of results.entries()) {
            const id = Object.keys(await redis.hgetall(`g:{${gameId}}:players`))
              .sort()
              .reverse()[i];
            const stored = await redis.hget(`g:{${gameId}}:a:${qIndex}`, id ?? '');
            const { receivedAt } = JSON.parse(stored ?? '{}') as { receivedAt: number };
            const expected = computeScore({
              points: question.points,
              correct: right[qIndex]?.[i] ?? false,
              responseMs: receivedAt - startsAt,
              timeLimitMs: endsAt - startsAt,
              streak: streaks[i] ?? 0,
            });
            streaks[i] = expected.streak;
            totals[i] = (totals[i] ?? 0) + expected.points;
            expect(result).toMatchObject({ ...expected, totalScore: totals[i] });
          }
          await host.saw('question:reveal', (r) => r.qIndex === qIndex);
          await host.get('question:next', { gameId, qIndex });
        }

        const endings = await Promise.all([
          ...players.map((p) => p.saw('game:ended')),
          host.saw('game:ended'),
        ]);
        expect(endings[0]?.podium.map((p) => p.score)).toEqual([...totals].sort((x, y) => y - x));
        for (const ending of endings) expect(ending).toEqual(endings[0]);
        for (const player of players) {
          expect(player.all('question:reveal')).toEqual(host.all('question:reveal'));
          expect(player.all('leaderboard:update')).toEqual(host.all('leaderboard:update'));
        }
      }),
    15_000,
  );

  it('refuses a late answer, and counts one sent to both replicas once', () =>
    withA(async (a) => {
      const { gameId, code } = await game([single, single]);
      const { host } = await attach(a, gameId);
      const first = await playerOn(a);
      const { playerId, rejoinToken } = await join(first, code, 'Ana');
      const second = await playerOn(b); // the same player in another tab
      await second.get('player:rejoin', { code, playerId, rejoinToken });
      await join(await playerOn(b), code, 'Bob');
      await host.get('game:start', { gameId });
      await openNow(gameId);
      const acks = await Promise.all([first, second].map((c) => answer(c, gameId, 0, ['a'])));
      expect(acks.every((ack) => ack.ok)).toBe(true);
      expect(acks.filter((ack) => ack.ok && ack.data.duplicate)).toHaveLength(1);
      await host.get('question:close', { gameId, qIndex: 0 });
      const { distribution } = await second.saw('question:reveal');
      expect(distribution).toEqual({ a: 1, b: 0, c: 0 });

      await host.get('question:next', { gameId, qIndex: 0 });
      await redis.hset(`g:{${gameId}}:state`, {
        startsAt: Date.now() - 20_000,
        endsAt: Date.now() - 1,
      });
      expect(await answer(first, gameId, 1, ['a'])).toMatchObject({ code: 'WINDOW_CLOSED' });
    }));

  it('restores a player on the other replica', () =>
    withA(async (a) => {
      const { gameId, code } = await game([single, single]);
      const { host } = await attach(a, gameId);
      const ana = await playerOn(b);
      const { playerId, rejoinToken } = await join(ana, code, 'Ana');
      await host.get('game:start', { gameId });
      await openNow(gameId);
      await answer(ana, gameId, 0, ['a']);
      const before = await ana.saw('player:result');
      ana.socket.disconnect();
      const again = await playerOn(a);
      const { snapshot } = await again.get('player:rejoin', { code, playerId, rejoinToken });
      expect(snapshot.me.result).toEqual(before);
      expect(snapshot.me).toMatchObject({ score: before.totalScore, rank: 1, streak: 1 });
    }));
});

describe('a replica dies', () => {
  it(
    'in the middle of a question: the other one finishes the game',
    () =>
      withA(async (a) => {
        const { gameId, code } = await game([{ ...single, timeLimitSec: 5 }, single]);
        const { host } = await attach(a, gameId);
        const [ana, bob] = [await playerOn(a), await playerOn(b)];
        const seat = await join(ana, code, 'Ana');
        await join(bob, code, 'Bob');
        await host.get('game:start', { gameId });
        await openNow(gameId);
        expect(await answer(ana, gameId, 0, ['a'])).toMatchObject({ ok: true });
        const dropped = new Promise((resolve) => ana.socket.once('disconnect', resolve));
        await a.kill();
        await dropped;

        const { endsAt } = await state(gameId);
        await bob.saw('question:reveal', () => true, 12_000);
        expect(Date.now() - endsAt).toBeGreaterThanOrEqual(0);
        expect(Date.now() - endsAt).toBeLessThan(2000);

        const { host: again, snapshot } = await attach(b, gameId);
        expect(snapshot).toMatchObject({ phase: 'REVEAL', answered: 1 });
        expect(snapshot.top[0]?.score).toBeGreaterThan(500);
        const back = await playerOn(b);
        const { playerId, rejoinToken } = seat;
        const { snapshot: own } = await back.get('player:rejoin', { code, playerId, rejoinToken });
        expect(own.me).toMatchObject({ score: snapshot.top[0]?.score, rank: 1, answer: ['a'] });

        await again.get('question:next', { gameId, qIndex: 0 });
        await openNow(gameId);
        await answer(back, gameId, 1, ['a']);
        await answer(bob, gameId, 1, ['a']);
        await bob.saw('player:result', (r) => r.qIndex === 1 && r.correct);
        await again.get('question:next', { gameId, qIndex: 1 });
        const { podium } = await bob.saw('game:ended');
        expect(podium.map((p) => p.nickname)).toEqual(['Ana', 'Bob']);
        expect(podium[0]?.score).toBeGreaterThan(1500);
      }),
    20_000,
  );

  it('before it could tell anyone about the question: the returning host repairs it', async () => {
    const { gameId, code } = await game([{ ...single, timeLimitSec: 5 }]);
    const bob = await playerOn(b);
    await join(bob, code, 'Bob');
    await store.start(gameId); // the state changed, but no timer and no message exist
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(bob.all('question:show')).toEqual([]);
    await attach(b, gameId);
    await bob.saw('question:show');
    await bob.saw('question:reveal', () => true, 10_000);
  }, 15_000);

  it(
    'does not count its connections any more',
    () =>
      withA(async (a) => {
        const { gameId, code } = await game([single]);
        const { host } = await attach(b, gameId);
        await join(await playerOn(a), code, 'Ana');
        await host.saw('lobby:update', (u) => u.players[0]?.connected === true);
        await a.kill();
        await host.get('lobby:lock', { gameId, locked: true });
        await vi.waitFor(
          () => expect(host.all('lobby:update').at(-1)?.players[0]?.connected).toBe(false),
          5000,
        );
      }),
    10_000,
  );
});
