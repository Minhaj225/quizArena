import { randomBytes, randomUUID } from 'node:crypto';
import { pino } from 'pino';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createGameStore } from '../src/game/gameStore.js';
import { createRedis } from '../src/infra/redis.js';
import { GameSessionModel } from '../src/models/gameSession.js';
import { PlayerResultModel } from '../src/models/playerResult.js';
import { createSaveGame } from '../src/results/saveGame.js';
import type { Mail } from '../src/infra/mailer.js';
import { UserModel } from '../src/models/user.js';
import { multi, single } from './helpers/finishedGame.js';
import { answer, hostOn, join, playerOn } from './helpers/gameClient.js';
import { startInstance, TEST_REDIS_URL } from './helpers/startInstance.js';
import { useTestDb } from './helpers/testDb.js';

useTestDb('persistTwo');
const logger = pino({ level: 'silent' });
const redis = createRedis(TEST_REDIS_URL, undefined, logger);
const HOST = 'a1'.repeat(12);
const QUIZ = 'b2'.repeat(12);

const open: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(open.splice(0).map((instance) => instance.close()));
});
afterAll(() => redis.disconnect());

/** Replicas that share games with each other but not with the other tests. */
function cluster() {
  const group = `test-persist-${randomUUID()}`;
  const store = createGameStore(redis, { group });
  const save = createSaveGame({ store, logger, onSaved: () => Promise.resolve() });
  const jobTiming = { sweepEveryMs: 200, lockMs: 500, retryMs: 5 };
  return {
    store,
    save,
    start: async (instanceId: string, saveGame: (gameId: string) => Promise<void> = save) => {
      const opts = { instanceId, redisUrl: TEST_REDIS_URL, group, saveGame, jobTiming };
      const instance = await startInstance(opts);
      open.push(instance);
      return {
        ...instance,
        async kill() {
          open.splice(open.indexOf(instance), 1);
          await instance.kill();
        },
      };
    },
    group,
    jobTiming,
    /** A game in Redis with one player that has asked its last question. */
    played: async (hostId = HOST) => {
      const gameId = randomBytes(12).toString('hex');
      const quiz = { title: 'T', questions: [single] };
      await store.create({ gameId, hostId, quizId: QUIZ, quiz });
      const tokenHash = 'x';
      await store.join({ gameId, nickname: 'Ana', tokenHash, clientMsgId: randomUUID() });
      await store.start(gameId);
      await store.close(gameId, 0);
      return gameId;
    },
  };
}

async function expectSaved(gameId: string, players = 1) {
  await vi.waitFor(
    async () => expect(await GameSessionModel.countDocuments({ _id: gameId })).toBe(1),
    { timeout: 8000, interval: 30 },
  );
  expect(await PlayerResultModel.countDocuments({ gameId })).toBe(players);
}

describe('a finished game is saved', () => {
  it('after a normal game on two replicas', async () => {
    const { store, start } = cluster();
    const [a, b] = [await start('A'), await start('B')];
    const gameId = randomBytes(12).toString('hex');
    const quiz = { title: 'T', questions: [single, multi] };
    const code = await store.create({ gameId, hostId: HOST, quizId: QUIZ, quiz });
    const [host, ana, bob] = [await hostOn(a, HOST), await playerOn(a), await playerOn(b)];
    await host.get('host:attach', { gameId, role: 'control' });
    await join(ana, code, 'Ana');
    await join(bob, code, 'Bob');
    for (const [qIndex, right] of [['b'], ['a', 'c']].entries()) {
      await host.get(qIndex === 0 ? 'game:start' : 'question:next', { gameId, qIndex: qIndex - 1 });
      await redis.hset(`g:{${gameId}}:state`, 'startsAt', Date.now() - 1000);
      expect(await answer(ana, gameId, qIndex, right)).toMatchObject({ ok: true });
      expect(await answer(bob, gameId, qIndex, ['a'])).toMatchObject({ ok: true });
      await host.saw('question:reveal', (p) => p.qIndex === qIndex);
    }
    await host.get('question:next', { gameId, qIndex: 1 });
    const { podium } = await bob.saw('game:ended');
    await expectSaved(gameId, 2);
    const players = await PlayerResultModel.find({ gameId }).sort({ rank: 1 }).lean();
    expect(
      players.map((p) => ({ rank: p.rank, nickname: p.nickname, score: p.finalScore })),
    ).toEqual(podium);
    await vi.waitFor(async () => expect((await store.state(gameId))?.saved).toBe(true));
  }, 20_000);

  it('when the host ends it early', async () => {
    const { store, start, played } = cluster();
    const gameId = await played();
    const host = await hostOn(await start('A'), HOST);
    await host.get('host:attach', { gameId, role: 'control' });
    await host.get('game:end', { gameId });
    await expectSaved(gameId);
    expect((await store.state(gameId))?.phase).toBe('ENDED');
  });

  it('when the replica died before it could order the save', async () => {
    const { store, start, played } = cluster();
    const gameId = await played();
    // Only the change in Redis: exactly what is left of a replica that dies right after it.
    await store.end(gameId);
    await start('B');
    await expectSaved(gameId);
  });

  it('when the replica dies in the middle of the save', async () => {
    const { store, start, played } = cluster();
    const gameId = await played();
    await store.end(gameId);
    const hang = vi.fn(() => new Promise<void>(() => {}));
    const a = await start('A', hang);
    await vi.waitFor(() => expect(hang).toHaveBeenCalled(), { timeout: 5000 });
    await start('B');
    await a.kill();
    await expectSaved(gameId);
  }, 15_000);

  it('when MongoDB is down for longer than all attempts', async () => {
    const { store, start, played } = cluster();
    const gameId = await played();
    const insert = vi
      .spyOn(PlayerResultModel, 'insertMany')
      .mockRejectedValue(new Error('no connection'));
    await store.end(gameId);
    await start('A');
    await vi.waitFor(() => expect(insert.mock.calls.length).toBeGreaterThan(8), { timeout: 8000 });
    expect((await store.activeGames()).unsaved).toEqual([gameId]);
    insert.mockRestore();
    await expectSaved(gameId);
  }, 20_000);

  it('when the replica is stopped during the save', async () => {
    const { store, save, start, played } = cluster();
    const gameId = await played();
    await store.end(gameId);
    const slow = vi.fn(async (id: string) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await save(id);
    });
    const a = await start('A', slow);
    await vi.waitFor(() => expect(slow).toHaveBeenCalled(), { timeout: 5000 });
    open.splice(0);
    await a.close();
    expect(await GameSessionModel.countDocuments({ _id: gameId })).toBe(1);
  });

  it('and then reported to the host by email, once', async () => {
    const { store, played, group, jobTiming } = cluster();
    const user = { email: 'host@example.com', passwordHash: 'x', name: 'Ana' };
    const gameId = await played((await UserModel.create(user)).id);
    await store.end(gameId);
    const send = vi.fn<(mail: Mail) => Promise<void>>().mockResolvedValue(undefined);
    const mailer = { enabled: true, send };
    for (const instanceId of ['A', 'B']) {
      const opts = { instanceId, redisUrl: TEST_REDIS_URL, group, jobTiming, mailer };
      open.push(await startInstance(opts));
    }
    await vi.waitFor(() => expect(send).toHaveBeenCalled(), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      to: user.email,
      idempotencyKey: `report-${gameId}`,
    });
    expect((await store.state(gameId))?.saved).toBe(true);
  });
});
