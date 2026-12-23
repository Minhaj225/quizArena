import { randomBytes, randomUUID } from 'node:crypto';
import type { Question } from '@quizarena/shared';
import { Queue } from 'bullmq';
import { pino } from 'pino';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createGameService } from '../src/game/gameService.js';
import { createGameStore } from '../src/game/gameStore.js';
import { createTimers } from '../src/game/timers.js';
import { createRedis } from '../src/infra/redis.js';
import { createRecorder } from './helpers/recorder.js';
import { TEST_REDIS_URL } from './helpers/startInstance.js';

const logger = pino({ level: 'silent' });
const HOST = 'host-1';
const closers: (() => Promise<unknown>)[] = [];
// At the very end, because the tests run at the same time: several wait for a real question.
afterAll(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

function setup(prefix = `test-${randomUUID()}`, serviceLogger = logger) {
  const redis = createRedis(TEST_REDIS_URL, undefined, logger);
  const store = createGameStore(redis, { group: prefix });
  const recorder = createRecorder();
  const timers = createTimers({
    redis,
    logger,
    prefix,
    onDue: (gameId, qIndex) => service.onDue(gameId, qIndex),
  });
  const gameEnded = vi.fn<(gameId: string) => Promise<void>>().mockResolvedValue(undefined);
  const service = createGameService({
    ...{ store, timers, out: recorder.out, logger: serviceLogger, gameEnded },
  });
  const queue = new Queue('game-timers', { connection: redis, prefix });
  closers.push(
    () => redis.del(`${prefix}:games:active`).then(() => redis.quit()),
    () => queue.obliterate({ force: true }).then(() => queue.close()),
    () => timers.close(),
  );
  return { store, service, gameEnded, timers, queue, prefix, ...recorder };
}
type Setup = ReturnType<typeof setup>;

const question = (over: Partial<Question> = {}): Question => ({
  id: 'q1',
  type: 'single',
  text: 'Capital of France?',
  options: ['a', 'b'].map((id) => ({ id, text: id })),
  correctOptionIds: ['a'],
  timeLimitSec: 20,
  points: 1000,
  ...over,
});

async function game({ store, service }: Setup, names: string[], questions = [question()]) {
  const gameId = randomBytes(12).toString('hex');
  const quiz = { title: 'T', questions };
  const code = await store.create({ gameId, hostId: HOST, quizId: 'q', quiz });
  const players: string[] = [];
  for (const nickname of names) {
    players.push((await service.join({ code, nickname, clientMsgId: randomUUID() })).playerId);
  }
  return { gameId, code, players };
}
/** Skips the "get ready" time. */
async function openNow(gameId: string) {
  const redis = createRedis(TEST_REDIS_URL, undefined, logger);
  await redis.hset(`g:{${gameId}}:state`, 'startsAt', Date.now() - 100);
  await redis.quit();
}
const answer = (s: Setup, gameId: string, playerId: string, qIndex = 0) =>
  s.service.submit({ gameId, playerId, qIndex, optionIds: ['a'] });

describe.concurrent('a question', () => {
  it('is shown without the answer, and reveals itself when the time is up', async () => {
    const s = setup();
    const { gameId, players } = await game(s, ['Ana'], [question({ timeLimitSec: 5 })]);
    await s.service.start(gameId);
    const [shown] = s.of('question:show');
    expect(shown).toMatchObject({ to: 'game', payload: { qIndex: 0, total: 1 } });
    expect(JSON.stringify(s.sent)).not.toContain('correct');
    expect(s.of('question:reveal')).toHaveLength(0);

    const { endsAt } = shown?.payload as { endsAt: number };
    await vi.waitFor(() => expect(s.of('player:result')).toHaveLength(1), 10_000);
    expect(Date.now()).toBeGreaterThanOrEqual(endsAt);
    expect(Date.now() - endsAt).toBeLessThan(1000);
    expect(s.of('question:reveal')[0]).toMatchObject({
      to: 'game',
      payload: { qIndex: 0, correctOptionIds: ['a'], distribution: { a: 0, b: 0 } },
    });
    expect(s.of('leaderboard:update')).toHaveLength(1);
    expect(s.of('player:result')[0]).toMatchObject({
      to: players[0],
      payload: { correct: false, rank: 1 },
    });
  }, 15_000);

  it('is revealed as soon as everyone has answered', async () => {
    const s = setup();
    const { gameId, players } = await game(s, ['Ana', 'Bob']);
    await s.service.start(gameId);
    await openNow(gameId);
    await answer(s, gameId, players[0] ?? '');
    await answer(s, gameId, players[1] ?? '');
    await vi.waitFor(() => expect(s.of('question:reveal')).toHaveLength(1), 500);
  });

  it('is revealed when the host closes it, or kicks the last player it waits for', async () => {
    const s = setup();
    const one = await game(s, ['Ana']);
    await s.service.start(one.gameId);
    await s.service.closeQuestion(one.gameId, 0);
    await vi.waitFor(() => expect(s.of('question:reveal')).toHaveLength(1), 500);

    const two = await game(s, ['Ana', 'Bob']);
    await s.service.start(two.gameId);
    await openNow(two.gameId);
    await answer(s, two.gameId, two.players[0] ?? '');
    await s.service.kick(two.gameId, two.players[1] ?? '');
    expect(s.removed).toEqual([two.players[1]]);
    expect(s.of('player:kicked')).toMatchObject([{ to: two.players[1] }]);
    await vi.waitFor(() => expect(s.of('question:reveal')).toHaveLength(2), 500);
  });

  it('gives the same results when two replicas close it at once', async () => {
    const a = setup();
    const b = setup(a.prefix);
    const { gameId, players } = await game(a, ['Ana', 'Bob']);
    await a.service.start(gameId);
    await openNow(gameId);
    await answer(a, gameId, players[0] ?? '');
    await Promise.all([a.service.onDue(gameId, 0), b.service.onDue(gameId, 0)]);
    const [first, second] = [a.of('player:result'), b.of('player:result')];
    expect(first).toHaveLength(2);
    expect(second).toEqual(first);
  });
});

describe.concurrent('recovering from a crash', () => {
  it('announces the reveal again when the job is repeated', async () => {
    const s = setup();
    const { gameId } = await game(s, ['Ana']);
    await s.service.start(gameId);
    await s.store.close(gameId, 0); // the replica died before it could tell anybody
    await s.service.onDue(gameId, 0);
    expect(s.of('question:reveal')).toHaveLength(1);
  });

  it('does not announce an old question', async () => {
    const s = setup();
    const { gameId } = await game(s, ['Ana'], [question(), question({ id: 'q2' })]);
    await s.service.start(gameId);
    await s.store.close(gameId, 0);
    await s.store.next(gameId, 0);
    await s.service.onDue(gameId, 0);
    expect(s.of('question:reveal')).toHaveLength(0);
    expect(s.of('question:show')).toHaveLength(1); // the one from start()
    expect(await s.store.state(gameId)).toMatchObject({ phase: 'QUESTION', qIndex: 1 });
  });

  it.each(['host', 'player'] as const)(
    'restores a lost timer and a lost question when the %s comes back',
    async (who) => {
      const s = setup();
      const { gameId, players } = await game(s, ['Ana'], [question({ timeLimitSec: 5 })]);
      await s.store.start(gameId); // no timer, no broadcast
      if (who === 'host') {
        await s.service.attach(gameId, 'control');
        expect(s.of('question:show')).toHaveLength(1);
      } else {
        const snapshot = await s.service.enter(gameId, players[0] ?? '');
        expect(snapshot.question?.qIndex).toBe(0);
      }
      expect(await s.queue.getDelayedCount()).toBe(1);
      await vi.waitFor(() => expect(s.of('question:reveal')).toHaveLength(1), 10_000);
    },
    15_000,
  );

  it('closes a question on request when its timer is gone or has failed', async () => {
    const s = setup();
    const { gameId } = await game(s, ['Ana']);
    await s.store.start(gameId);
    await s.service.closeQuestion(gameId, 0);
    await vi.waitFor(() => expect(s.of('question:reveal')).toHaveLength(1), 500);
  });
});

describe.concurrent('a timer that has failed for good', () => {
  it('does not stand in the way of a new one', async () => {
    const redis = createRedis(TEST_REDIS_URL, undefined, logger);
    const prefix = `test-${randomUUID()}`;
    let runs = 0;
    let broken = true;
    const timers = createTimers({
      redis,
      logger,
      prefix,
      onDue: () => {
        runs += 1;
        return broken ? Promise.reject(new Error('OOM')) : Promise.resolve();
      },
    });
    const queue = new Queue('game-timers', { connection: redis, prefix });
    closers.push(
      () => redis.quit(),
      () => queue.obliterate({ force: true }).then(() => queue.close()),
      () => timers.close(),
    );
    await timers.schedule('g', 0, 0);
    await vi.waitFor(async () => expect(await queue.getFailedCount()).toBe(1), 10_000);
    broken = false;
    await timers.schedule('g', 0, 0);
    await vi.waitFor(() => expect(runs).toBe(6), 2000);
  }, 15_000);
});

describe.concurrent('the end', () => {
  it('reveals a running question first', async () => {
    const s = setup();
    const { gameId } = await game(s, ['Ana']);
    await s.service.start(gameId);
    await s.service.end(gameId);
    const events = s.sent.map((x) => x.event);
    expect(events.indexOf('question:reveal')).toBeGreaterThan(-1);
    expect(events.indexOf('game:ended')).toBeGreaterThan(events.indexOf('player:result'));
    expect(s.of('game:ended')[0]).toMatchObject({
      payload: { gameId, podium: [{ rank: 1, nickname: 'Ana', score: 0 }] },
    });
  });

  it('comes after the last question', async () => {
    const s = setup();
    const { gameId } = await game(s, ['Ana']);
    await s.service.start(gameId);
    await s.store.close(gameId, 0);
    await s.service.next(gameId, 0);
    expect(s.of('game:ended')).toHaveLength(1);
  });
});

describe.concurrent('updates', () => {
  it('reports progress at most 4 times a second, and always the last count', async () => {
    const s = setup();
    const names = Array.from({ length: 50 }, (_, i) => `Player ${i}`);
    const { gameId, players } = await game(s, [...names, 'Sleepy']);
    await s.service.start(gameId);
    await openNow(gameId);
    await Promise.all(players.slice(0, 50).map((id) => answer(s, gameId, id)));
    await vi.waitFor(
      () =>
        expect(s.of('question:progress').at(-1)?.payload).toEqual({
          qIndex: 0,
          answered: 50,
          total: 51,
        }),
      1000,
    );
    expect(s.of('question:progress').length).toBeLessThanOrEqual(4);
  });

  it('gives hosts the final count with the reveal', async () => {
    const s = setup();
    const { gameId, players } = await game(s, ['Ana', 'Bob']);
    await s.service.start(gameId);
    await openNow(gameId);
    // The second one is held back by the throttle until after the reveal.
    for (const id of players) await answer(s, gameId, id);
    await vi.waitFor(() => expect(s.of('question:reveal')).toHaveLength(1), 500);
    await vi.waitFor(() =>
      expect(s.of('question:progress').at(-1)).toMatchObject({
        to: 'hosts',
        payload: { qIndex: 0, answered: 2, total: 2 },
      }),
    );
  });

  it('logs every step of a game once', async () => {
    const lines: string[] = [];
    const s = setup(undefined, pino({ level: 'info' }, { write: (line) => lines.push(line) }));
    const { gameId } = await game(s, ['Ana']);
    await s.service.start(gameId);
    await s.service.closeQuestion(gameId, 0);
    await vi.waitFor(() => expect(s.of('question:reveal')).toHaveLength(1));
    await s.service.next(gameId, 0);
    await s.service.next(gameId, 0);
    await vi.waitFor(() => expect(lines).toHaveLength(3));
    expect(lines.map((line) => JSON.parse(line) as object)).toMatchObject(
      ['QUESTION', 'REVEAL', 'ENDED'].map((phase) => ({ gameId, phase, players: 1 })),
    );
  });

  it('tells hosts who is there, and players only how many', async () => {
    const s = setup();
    const { gameId, players } = await game(s, ['Ana']);
    s.online.players.add(players[0] ?? '');
    s.sent.length = 0;
    await s.service.lock(gameId, true);
    await vi.waitFor(() => expect(s.of('lobby:update').length).toBeGreaterThanOrEqual(2), 1000);
    const common = { count: 1, locked: true, hostConnected: true };
    const [toHosts, toPlayers] = ['hosts', 'players'].map(
      (to) => s.of('lobby:update').findLast((x) => x.to === to)?.payload,
    );
    expect(toPlayers).toEqual(common);
    expect(toHosts).toEqual({
      ...common,
      players: [{ id: players[0], nickname: 'Ana', connected: true }],
    });
  });
});

describe.concurrent('refusals', () => {
  it('names the reason', async () => {
    const s = setup();
    const { gameId, code } = await game(s, []);
    const join = (over: object) =>
      s.service.join({ code, nickname: 'Ana', clientMsgId: randomUUID(), ...over });
    await expect(join({ code: '0000000' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(join({ nickname: 'sh1t' })).rejects.toMatchObject({ code: 'NICKNAME_REJECTED' });
    await expect(s.service.start(gameId)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(s.service.authorise(gameId, 'someone')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(answer(s, gameId, 'nobody')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('lets a player back in only with the right token', async () => {
    const s = setup();
    const { code } = await game(s, []);
    const seat = await s.service.join({ code, nickname: 'Ana', clientMsgId: randomUUID() });
    const { playerId, rejoinToken } = seat;
    await expect(s.service.rejoin({ code, playerId, rejoinToken })).resolves.toBe(seat.gameId);
    await expect(
      s.service.rejoin({ code, playerId, rejoinToken: `${rejoinToken}x` }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await s.service.kick(seat.gameId, playerId);
    await expect(s.service.rejoin({ code, playerId, rejoinToken })).rejects.toMatchObject({
      code: 'KICKED',
    });
  });
});

describe.concurrent('the end of a game', () => {
  async function atLastReveal(s: Setup) {
    const { gameId } = await game(s, ['Ana']);
    await s.service.start(gameId);
    await s.store.close(gameId, 0);
    return gameId;
  }

  it('orders the save after the last question', async () => {
    const s = setup();
    const gameId = await atLastReveal(s);
    expect(s.gameEnded).not.toHaveBeenCalled();
    await s.service.next(gameId, 0);
    expect(s.gameEnded).toHaveBeenCalledExactlyOnceWith(gameId);
  });

  it('orders the save when the host ends the game, and not again once it is saved', async () => {
    const s = setup();
    const gameId = await atLastReveal(s);
    await s.service.end(gameId);
    expect(s.gameEnded).toHaveBeenCalledExactlyOnceWith(gameId);
    await s.store.markSaved(gameId);
    await s.service.end(gameId);
    expect(s.gameEnded).toHaveBeenCalledOnce();
  });

  it('shows the podium even when the save cannot be ordered', async () => {
    const s = setup();
    const gameId = await atLastReveal(s);
    s.gameEnded.mockRejectedValue(new Error('queue'));
    await s.service.end(gameId);
    expect(s.of('game:ended')).toHaveLength(1);
  });
});
