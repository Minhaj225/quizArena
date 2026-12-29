import { randomBytes, randomUUID } from 'node:crypto';
import type { Question } from '@quizarena/shared';
import { pino } from 'pino';
import { io } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGameStore } from '../src/game/gameStore.js';
import { createRedis } from '../src/infra/redis.js';
import { answer, hostOn, join, playerOn, type HostClient } from './helpers/gameClient.js';
import { startInstance, TEST_REDIS_URL } from './helpers/startInstance.js';
import { randomIp } from './helpers/testApi.js';

const redis = createRedis(TEST_REDIS_URL, undefined, pino({ level: 'silent' }));
const group = `test-game-${randomUUID()}`;
const store = createGameStore(redis, { group });
let server: Awaited<ReturnType<typeof startInstance>>;
beforeAll(async () => {
  server = await startInstance({ instanceId: 'game', redisUrl: TEST_REDIS_URL, group });
});
afterAll(async () => {
  await server?.close();
  redis.disconnect();
});

const HOST = 'a1'.repeat(12);
const question: Question = {
  id: 'q1',
  type: 'single',
  text: 'Capital of France?',
  options: ['a', 'b'].map((id) => ({ id, text: id })),
  correctOptionIds: ['a'],
  timeLimitSec: 20,
  points: 1000,
};

async function game(questions = [question, question]) {
  const gameId = randomBytes(12).toString('hex');
  const quiz = { title: 'Capitals', questions };
  const code = await store.create({ gameId, hostId: HOST, quizId: 'q', quiz });
  return { gameId, code };
}
async function attached(gameId: string, role: 'control' | 'projector' = 'control') {
  const host = await hostOn(server, HOST);
  const { snapshot } = await host.get('host:attach', { gameId, role });
  return { host, snapshot };
}
async function startNow(host: HostClient, gameId: string) {
  await host.get('game:start', { gameId });
  await redis.hset(`g:{${gameId}}:state`, 'startsAt', Date.now() - 1000);
}

describe('/host', () => {
  it.each([
    ['without a login', {}],
    ['with a forged login', { cookie: 'access=abc.def.ghi' }],
  ])('refuses a connection %s', async (_name, extraHeaders) => {
    const socket = io(`${server.url}/host`, {
      transports: ['websocket'],
      auth: { v: 1 },
      reconnection: false,
      forceNew: true,
      extraHeaders,
    });
    const error = await new Promise<Error>((resolve) => socket.once('connect_error', resolve));
    expect(error.message).toBe('UNAUTHORIZED');
    socket.disconnect();
  });

  it('keeps other hosts out of a game', async () => {
    const { gameId } = await game();
    const stranger = await hostOn(server, 'b2'.repeat(12));
    const refused = { ok: false, code: 'NOT_FOUND' };
    expect(await stranger.ask('host:attach', { gameId, role: 'control' })).toMatchObject(refused);
    expect(await stranger.ask('game:start', { gameId })).toMatchObject(refused);
    expect(await stranger.ask('game:end', { gameId })).toMatchObject(refused);
    expect(await stranger.ask('lobby:lock', { gameId, locked: true })).toMatchObject(refused);
    expect(await store.state(gameId)).toMatchObject({ phase: 'LOBBY', locked: false });
  });

  it('answers time:sync', async () => {
    const host = await hostOn(server, HOST);
    expect(await host.get('time:sync', { t0: 1 })).toMatchObject({ instance: 'game' });
  });
});

describe('the lobby', () => {
  it('shows the host who comes and goes, and players how many', async () => {
    const { gameId, code } = await game();
    const { host, snapshot } = await attached(gameId);
    expect(snapshot).toMatchObject({ code, players: [], phase: 'LOBBY' });

    const ana = await playerOn(server);
    const { playerId, snapshot: own } = await join(ana, code, ' Ana ');
    expect(own).toMatchObject({ gameId, hostConnected: true, me: { nickname: 'Ana', score: 0 } });
    await host.saw('lobby:update', (u) => u.players[0]?.connected === true);
    expect(host.all('lobby:update').at(-1)?.players).toEqual([
      { id: playerId, nickname: 'Ana', connected: true },
    ]);
    const update = await ana.saw('lobby:update');
    expect(update).toEqual({ count: 1, locked: false, hostConnected: true });

    ana.socket.disconnect();
    await host.saw('lobby:update', (u) => u.players[0]?.connected === false);
  });

  it('tells players when the host is gone', async () => {
    const { gameId, code } = await game();
    const { host } = await attached(gameId);
    await attached(gameId, 'projector'); // a projector alone cannot run the game
    const ana = await playerOn(server);
    await join(ana, code, 'Ana');
    host.socket.disconnect();
    await ana.saw('lobby:update', (u) => !u.hostConnected);
  });

  it('can be locked', async () => {
    const { gameId, code } = await game();
    const { host } = await attached(gameId);
    await host.get('lobby:lock', { gameId, locked: true });
    const ana = await playerOn(server);
    const payload = { code, nickname: 'Ana', clientMsgId: randomUUID() };
    expect(await ana.ask('player:join', payload)).toEqual({
      ok: false,
      code: 'ROOM_LOCKED',
      message: 'The host has locked this room',
    });
  });

  it('removes a kicked player for good', async () => {
    const { gameId, code } = await game();
    const { host } = await attached(gameId);
    const [ana, bob] = [await playerOn(server), await playerOn(server)];
    const seat = await join(ana, code, 'Ana');
    await join(bob, code, 'Bob');
    await host.get('player:kick', { gameId, playerId: seat.playerId });
    await ana.saw('player:kicked');
    await host.saw('lobby:update', (u) => u.count === 1);

    await startNow(host, gameId);
    await bob.saw('question:show');
    expect(ana.all('question:show')).toEqual([]);
    expect(await answer(ana, gameId, 0, ['a'])).toMatchObject({ ok: false, code: 'KICKED' });
    const { playerId, rejoinToken } = seat;
    const again = await playerOn(server);
    expect(await again.ask('player:rejoin', { code, playerId, rejoinToken })).toMatchObject({
      ok: false,
      code: 'KICKED',
    });
  });
});

describe('a running game', () => {
  it('goes from question to reveal to the end', async () => {
    const { gameId, code } = await game();
    const { host } = await attached(gameId);
    const { host: projector } = await attached(gameId, 'projector');
    const ana = await playerOn(server);
    await join(ana, code, 'Ana');
    await startNow(host, gameId);
    const shown = await ana.saw('question:show');
    expect(shown).toMatchObject({ qIndex: 0, total: 2, text: question.text });
    expect(shown).not.toHaveProperty('correctOptionIds');

    expect(await answer(ana, gameId, 0, ['a'])).toEqual({ ok: true, data: { accepted: true } });
    await host.saw('question:progress', (p) => p.answered === 1 && p.total === 1);
    const result = await ana.saw('player:result');
    expect(result).toMatchObject({ correct: true, rank: 1, streak: 1 });
    const reveal = await projector.saw('question:reveal');
    expect(reveal).toMatchObject({ correctOptionIds: ['a'], distribution: { a: 1, b: 0 } });
    const { top } = await projector.saw('leaderboard:update');
    expect(top).toEqual([{ rank: 1, nickname: 'Ana', score: result.totalScore }]);

    await host.get('question:next', { gameId, qIndex: 0 });
    await ana.saw('question:show', (q) => q.qIndex === 1);
    await host.get('question:close', { gameId, qIndex: 1 });
    await ana.saw('question:reveal', (r) => r.qIndex === 1);
    await host.get('question:next', { gameId, qIndex: 1 });
    expect((await ana.saw('game:ended')).podium).toHaveLength(1);
  });

  it('gives a returning player everything back', async () => {
    const { gameId, code } = await game();
    const { host } = await attached(gameId);
    const [ana, bob] = [await playerOn(server), await playerOn(server)];
    const { playerId, rejoinToken } = await join(ana, code, 'Ana');
    await join(bob, code, 'Bob');
    await startNow(host, gameId);
    await answer(ana, gameId, 0, ['a']);
    ana.socket.disconnect();

    const again = await playerOn(server);
    const wrong = { code, playerId, rejoinToken: 'guess' };
    expect(await again.ask('player:rejoin', wrong)).toMatchObject({ code: 'NOT_FOUND' });
    const { snapshot } = await again.get('player:rejoin', { code, playerId, rejoinToken });
    expect(snapshot).toMatchObject({
      phase: 'QUESTION',
      question: { qIndex: 0 },
      me: { id: playerId, answer: ['a'], canAnswer: true },
    });
    expect((snapshot.question?.endsAt ?? 0) - snapshot.serverNow).toBeGreaterThan(15_000);
    await host.get('question:close', { gameId, qIndex: 0 });
    await again.saw('player:result', (r) => r.correct);
  });

  it('refuses an answer from a socket without a seat, or for another game', async () => {
    const [one, two] = [await game(), await game()];
    const { host } = await attached(one.gameId);
    const [ana, guest] = [await playerOn(server), await playerOn(server)];
    await join(ana, one.code, 'Ana');
    await startNow(host, one.gameId);
    const refused = { ok: false, code: 'NOT_FOUND' };
    expect(await answer(guest, one.gameId, 0, ['a'])).toMatchObject(refused);
    expect(await answer(ana, two.gameId, 0, ['a'])).toMatchObject(refused);
  });

  it('sends only the new game to a socket that changes games', async () => {
    const [one, two] = [await game(), await game()];
    const { host } = await attached(one.gameId);
    const [ana, bob] = [await playerOn(server), await playerOn(server)];
    await join(bob, one.code, 'Bob');
    await join(ana, one.code, 'Ana');
    await join(ana, two.code, 'Ana');
    await startNow(host, one.gameId);
    await bob.saw('question:show');
    expect(ana.all('question:show')).toEqual([]);
  });
});

describe('limits', () => {
  it('allows 5 answers a second per socket', async () => {
    const { gameId, code } = await game();
    const ana = await playerOn(server);
    await join(ana, code, 'Ana');
    const acks = await Promise.all(Array.from({ length: 6 }, () => answer(ana, gameId, 0, ['a'])));
    const codes = acks.map((ack) => (ack.ok ? 'ok' : ack.code));
    expect(codes.filter((c) => c === 'RATE_LIMITED')).toHaveLength(1);
  });

  it('allows 60 joins a minute per IP, and does not count players who come back', async () => {
    const { code } = await game();
    const ip = randomIp();
    const ana = await playerOn(server, ip);
    const { playerId, rejoinToken } = await join(ana, code, 'Ana');
    const tries = Array.from({ length: 60 }, () =>
      ana.ask('player:join', { code, nickname: 'Ana', clientMsgId: randomUUID() }),
    );
    const codes = (await Promise.all(tries)).map((ack) => (ack.ok ? 'ok' : ack.code));
    expect(codes.filter((c) => c === 'NICKNAME_TAKEN')).toHaveLength(59);
    expect(codes.filter((c) => c === 'RATE_LIMITED')).toHaveLength(1);
    const again = await playerOn(server, ip);
    await again.get('player:rejoin', { code, playerId, rejoinToken });
  });

  describe('with a bypass token, for load tests', () => {
    const TOKEN = 'load-test-token-1';
    let loaded: typeof server;
    beforeAll(async () => {
      loaded = await startInstance({
        ...{ instanceId: 'loaded', redisUrl: TEST_REDIS_URL, group },
        env: { RATE_LIMIT_BYPASS_TOKEN: TOKEN },
      });
    });
    afterAll(() => loaded?.close());

    /** How many of 61 joins from one address the limit refuses. */
    async function refusedJoins(on: typeof server, auth: { bypass?: string }) {
      const { code } = await game();
      const player = await playerOn(on, randomIp(), auth);
      const acks = await Promise.all(
        Array.from({ length: 61 }, (_, i) =>
          player.ask('player:join', { code, nickname: `P${i}`, clientMsgId: randomUUID() }),
        ),
      );
      return acks.filter((ack) => !ack.ok && ack.code === 'RATE_LIMITED').length;
    }

    it('does not limit the joins of clients that have it', async () => {
      expect(await refusedJoins(loaded, { bypass: TOKEN })).toBe(0);
    });

    it.each([{}, { bypass: '' }, { bypass: `${TOKEN}x` }])('limits a client with %j', async (a) => {
      expect(await refusedJoins(loaded, a)).toBe(1);
    });

    it.each(['', TOKEN])('is off on a server without one, for a client with %j', async (bypass) => {
      expect(await refusedJoins(server, { bypass })).toBe(1);
    });

    it('still limits answers', async () => {
      const { gameId, code } = await game();
      const ana = await playerOn(loaded, randomIp(), { bypass: TOKEN });
      await join(ana, code, 'Ana');
      const acks = await Promise.all(
        Array.from({ length: 6 }, () => answer(ana, gameId, 0, ['a'])),
      );
      expect(acks.filter((ack) => !ack.ok && ack.code === 'RATE_LIMITED')).toHaveLength(1);
    });
  });
});

describe('malformed messages', () => {
  it('are answered with BAD_REQUEST', async () => {
    const { gameId } = await game();
    const [ana, host] = [await playerOn(server), await hostOn(server, HOST)];
    const ask = (socket: typeof ana.socket, event: string, ...args: unknown[]) =>
      socket.timeout(2000).emitWithAck(event, ...args) as Promise<unknown>;
    const bad = { ok: false, code: 'BAD_REQUEST' };
    for (const event of ['player:join', 'player:rejoin', 'answer:submit']) {
      expect(await ask(ana.socket, event, { code: 5 }), event).toMatchObject(bad);
      expect(await ask(ana.socket, event), event).toMatchObject(bad);
    }
    for (const event of ['host:attach', 'lobby:lock', 'player:kick', 'question:next']) {
      expect(await ask(host.socket, event, { gameId }), event).toMatchObject(bad);
    }
    expect(await ask(host.socket, 'game:start', null)).toMatchObject(bad);
  });

  it('do not crash the server without an ack', async () => {
    const ana = await playerOn(server);
    ana.socket.emit('player:join', { code: '123456' });
    ana.socket.emit('answer:submit');
    expect(await ana.get('time:sync', { t0: 1 })).toMatchObject({ instance: 'game' });
  });

  it('host events do not exist for players', async () => {
    const { gameId, code } = await game();
    const ana = await playerOn(server);
    await join(ana, code, 'Ana');
    await expect(ana.socket.timeout(300).emitWithAck('game:start', { gameId })).rejects.toThrow();
    expect(await store.state(gameId)).toMatchObject({ phase: 'LOBBY' });
  });
});

describe('a replica that has just died', () => {
  it('does not keep anyone waiting', async () => {
    const { gameId, code } = await game();
    const ana = await playerOn(server);
    const { playerId, rejoinToken } = await join(ana, code, 'Ana');
    // Counted as a replica by the adapter, but it never answers.
    const ghost = createRedis(TEST_REDIS_URL, undefined, pino({ level: 'silent' }));
    await ghost.subscribe(
      ...['/play', '/host'].map((name) => `${server.channelPrefix}-request#${name}#`),
    );
    try {
      const startedAt = Date.now();
      const { host, snapshot } = await attached(gameId);
      const again = await playerOn(server);
      await again.get('player:rejoin', { code, playerId, rejoinToken });
      expect(Date.now() - startedAt).toBeLessThan(2000);
      expect(snapshot.players).toMatchObject([{ id: playerId, connected: true }]);
      ana.socket.disconnect();
      again.socket.disconnect();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await ghost.quit();
      // The update that could not be made is made up for.
      await host.saw('lobby:update', (u) => u.players[0]?.connected === false);
    } finally {
      ghost.disconnect();
    }
  });
});

describe('one phone that joins twice', () => {
  it('only gets the results of the last name', async () => {
    const { gameId, code } = await game();
    const { host } = await attached(gameId);
    const phone = await playerOn(server);
    await join(phone, code, 'Ana');
    await join(phone, code, 'Ana B');
    await startNow(host, gameId);
    await host.get('question:close', { gameId, qIndex: 0 });
    await phone.saw('player:result');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(phone.all('player:result')).toHaveLength(1);
  });
});
