import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createApp, type ReadinessProbe } from '../src/http/app.js';

const config = loadConfig({
  NODE_ENV: 'test',
  INSTANCE_ID: 'test-1',
  GIT_SHA: 'abc123',
  MONGODB_URI: 'mongodb://unused',
  REDIS_URL: 'redis://unused',
  CORS_ORIGIN: 'https://app.test',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
});
const logger = pino({ level: 'silent' });
const up = () => Promise.resolve(true);
const down = () => Promise.resolve(false);

const app = (readiness: Partial<ReadinessProbe> = {}) =>
  createApp({ config, logger, readiness: { redis: up, mongo: up, ...readiness } });

describe('GET /health', () => {
  it('reports instance and version', async () => {
    const res = await request(app()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', instance: 'test-1', version: 'abc123' });
    expect(res.headers['x-instance']).toBe('test-1');
  });

  it('allows the configured origin with credentials', async () => {
    const res = await request(app()).get('/health').set('Origin', 'https://app.test');
    expect(res.headers['access-control-allow-origin']).toBe('https://app.test');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('sends no CORS origin header to other origins', async () => {
    const res = await request(app()).get('/health').set('Origin', 'https://evil.test');
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('GET /ready', () => {
  it('is ready when redis and mongo answer', async () => {
    const res = await request(app()).get('/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ready', redis: 'ok', mongo: 'ok', instance: 'test-1' });
  });

  it('returns 503 naming the dependency that is down', async () => {
    const res = await request(app({ redis: down })).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'not_ready', redis: 'down', mongo: 'ok' });
  });

  it('treats a throwing probe as down', async () => {
    const res = await request(app({ mongo: () => Promise.reject(new Error('boom')) })).get(
      '/ready',
    );
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ mongo: 'down' });
  });

  it('treats a probe that never answers as down', async () => {
    // ioredis queues commands while disconnected, so a ping can hang indefinitely.
    const res = await request(app({ redis: () => new Promise<boolean>(() => {}) })).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ redis: 'down' });
  }, 5000);
});

describe('unknown routes', () => {
  it('returns a JSON 404', async () => {
    const res = await request(app()).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(res.headers['x-instance']).toBe('test-1');
  });
});
