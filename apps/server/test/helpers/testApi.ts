import { randomInt, randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll } from 'vitest';
import { createGameStore } from '../../src/game/gameStore.js';
import { createApi } from '../../src/http/api.js';
import type { Reports } from '../../src/http/routes/games.js';
import { createApp } from '../../src/http/app.js';
import { createRedis } from '../../src/infra/redis.js';
import { TEST_REDIS_URL } from './startInstance.js';
import { TEST_ORIGIN, testConfig } from './testConfig.js';

const logger = pino({ level: 'silent' });
const up = () => Promise.resolve(true);

/** Rate limits are per IP and live in a shared Redis, so every client gets its own address. */
export const randomIp = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(256)}`;

/** The whole HTTP app on real Mongo and Redis. Also call useTestDb() in the test file. */
export function testApi(opts: { env?: NodeJS.ProcessEnv; redis?: Redis; reports?: Reports } = {}) {
  const config = testConfig(opts.env);
  const redis = opts.redis ?? createRedis(TEST_REDIS_URL, undefined, logger);
  afterAll(async () => {
    // Some tests hand in a connection that is down.
    if (redis.status === 'ready') await redis.del(`${group}:games:active`);
    redis.disconnect();
  });
  const group = `test-api-${randomUUID()}`;
  const store = createGameStore(redis, { group });
  const api = createApi({
    ...{ config, redis, store },
    reports: opts.reports ?? { enabled: false, send: () => Promise.resolve() },
  });
  const app = createApp({ config, logger, readiness: { redis: up, mongo: up }, api });
  return {
    config,
    app,
    redis,
    store,
    group,
    /** A browser on the web app's origin: keeps cookies between requests. */
    agent: (ip = randomIp()) =>
      request.agent(app).set('Origin', TEST_ORIGIN).set('X-Forwarded-For', ip),
  };
}

let users = 0;
export const newUser = () => ({
  email: `user${(users += 1)}@example.com`,
  password: 'correct horse',
  name: 'Ana',
});
