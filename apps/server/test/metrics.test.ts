import { randomBytes, randomUUID } from 'node:crypto';
import type { Question } from '@quizarena/shared';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createGameStore } from '../src/game/gameStore.js';
import { createApp } from '../src/http/app.js';
import { createRedis } from '../src/infra/redis.js';
import { createMetrics, type MetricsResponse } from '../src/metrics.js';
import { answer, hostOn, join, playerOn } from './helpers/gameClient.js';
import { startInstance, TEST_REDIS_URL } from './helpers/startInstance.js';

const TOKEN = 'a-secret-of-some-length';
const none = { waiting: 0, active: 0, delayed: 0, failed: 0 };

describe('a replica', () => {
  const group = `test-metrics-${randomUUID()}`;
  const redis = createRedis(TEST_REDIS_URL, undefined, pino({ level: 'silent' }));
  const store = createGameStore(redis, { group });
  const saveGame = vi.fn<(gameId: string) => Promise<void>>().mockRejectedValue(new Error('down'));
  let server: Awaited<ReturnType<typeof startInstance>>;
  beforeAll(async () => {
    server = await startInstance({
      ...{ instanceId: 'metrics', redisUrl: TEST_REDIS_URL, group, saveGame },
      jobTiming: { retryMs: 1, sweepEveryMs: 60_000 },
    });
  });
  afterAll(async () => {
    await server?.close();
    const left = await redis.keys(`${group}:*`);
    if (left.length > 0) await redis.del(left);
    redis.disconnect();
  });

  const read = async () => {
    const res = await request(server.url).get('/metrics').set('Authorization', 'Bearer dev');
    expect(res.status).toBe(200);
    return res.body as MetricsResponse;
  };

  it('counts sockets, answers, games and jobs', async () => {
    expect(await read()).toMatchObject({
      ...{ instance: 'metrics', version: 'dev', sockets: { play: 0, host: 0 } },
      answers: { accepted: 0, duplicate: 0, rejected: {} },
      games: { running: 0, unsaved: 0 },
      queues: { 'game-timers': none, 'game-persist': none, email: none },
    });

    const question: Question = {
      ...{ id: 'q1', type: 'single', text: 'Capital of France?', correctOptionIds: ['a'] },
      options: ['a', 'b'].map((id) => ({ id, text: id })),
      ...{ timeLimitSec: 20, points: 1000 },
    };
    const gameId = randomBytes(12).toString('hex');
    const hostId = 'a1'.repeat(12);
    const quiz = { title: 'Capitals', questions: [question] };
    const code = await store.create({ gameId, hostId, quizId: 'q', quiz });
    const [ana, bob] = [await playerOn(server), await playerOn(server)];
    await join(ana, code, 'Ana');
    await join(bob, code, 'Bob');
    const host = await hostOn(server, hostId);
    await host.get('host:attach', { gameId, role: 'control' });
    await host.get('game:start', { gameId });
    const { startsAt } = await ana.saw('question:show');
    await new Promise((resolve) => setTimeout(resolve, startsAt - Date.now() + 50));

    await answer(ana, gameId, 0, ['a']);
    await answer(ana, gameId, 0, ['a']);
    const running = await read();
    expect(running).toMatchObject({
      sockets: { play: 2, host: 1 },
      answers: { accepted: 1, duplicate: 1, rejected: {} },
      games: { running: 1, unsaved: 0 },
      queues: { 'game-timers': { ...none, delayed: 1 } },
    });

    await host.get('game:end', { gameId });
    expect((await answer(bob, gameId, 0, ['a'])).ok).toBe(false);
    await ana.ask('answer:submit', { gameId, qIndex: -1, optionIds: [], clientMsgId: 'x' });
    await vi.waitFor(
      async () => expect((await read()).queues?.['game-persist']).toEqual({ ...none, failed: 1 }),
      { timeout: 4000 },
    );
    const over = await read();
    expect(over.games).toEqual({ running: 0, unsaved: 1 });
    expect(over.answers).toEqual({
      ...{ accepted: 1, duplicate: 1 },
      rejected: { WINDOW_CLOSED: 1, BAD_REQUEST: 1 },
    });
  }, 15_000);

  it('counts answers that come too fast as rejected', async () => {
    const before = (await read()).answers.rejected.RATE_LIMITED ?? 0;
    const client = await playerOn(server);
    const id = 'f'.repeat(24);
    await Promise.all(Array.from({ length: 7 }, () => answer(client, id, 0, ['a'])));
    expect((await read()).answers.rejected.RATE_LIMITED).toBe(before + 2);
  });
});

describe('GET /metrics', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://unused',
    REDIS_URL: 'redis://unused',
    CORS_ORIGIN: 'https://app.test',
    JWT_ACCESS_SECRET: 'x'.repeat(32),
    METRICS_TOKEN: TOKEN,
  });

  function setup() {
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => void lines.push(line) });
    const up = () => Promise.resolve(true);
    const metrics = createMetrics({
      config,
      logger,
      sockets: () => ({ play: 0, host: 0 }),
      // Redis is down: one never answers, the other fails.
      games: () => new Promise(() => {}),
      queues: () => Promise.reject(new Error('connection lost')),
    });
    const app = createApp({ config, logger, readiness: { redis: up, mongo: up }, metrics });
    return { app, lines };
  }

  it.each([
    ['no token', undefined],
    ['a wrong one', `Bearer ${'b'.repeat(TOKEN.length)}`],
    ['a shorter one', `Bearer ${TOKEN.slice(0, -1)}`],
    ['another scheme', `Basic ${TOKEN}`],
    ['the bare token', TOKEN],
  ])('refuses %s', async (_name, header) => {
    const req = request(setup().app).get('/metrics');
    const res = await (header ? req.set('Authorization', header) : req);
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('still answers without Redis, and keeps the token out of the log', async () => {
    const { app, lines } = setup();
    const startedAt = Date.now();
    const res = await request(app).get('/metrics').set('Authorization', `Bearer ${TOKEN}`);
    expect(Date.now() - startedAt).toBeLessThan(3000);
    expect(res.status).toBe(200);
    const body = res.body as MetricsResponse;
    expect(body).toMatchObject({ games: null, queues: null });
    expect(body.heapUsedMb).toBeGreaterThan(1);
    expect(body.rssMb).toBeGreaterThan(body.heapUsedMb);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('')).not.toContain(TOKEN);
  });

  it('shows a blocked event loop, and forgets it after the request', async () => {
    const { app } = setup();
    const read = async () => {
      const res = await request(app).get('/metrics').set('Authorization', `Bearer ${TOKEN}`);
      return (res.body as MetricsResponse).eventLoopLagP99Ms;
    };
    await new Promise((resolve) => setTimeout(resolve, 100));
    const until = Date.now() + 400;
    while (Date.now() < until);
    expect(await read()).toBeGreaterThan(200);
    expect(await read()).toBeLessThan(200);
  });
});
