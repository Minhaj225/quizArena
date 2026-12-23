import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/http/app.js';

const config = loadConfig({
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://unused',
  REDIS_URL: 'redis://unused',
  CORS_ORIGIN: 'https://app.test',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
});

function setup() {
  const lines: string[] = [];
  const logger = pino({ level: 'info' }, { write: (line: string) => void lines.push(line) });
  const up = () => Promise.resolve(true);
  return { lines, app: createApp({ config, logger, readiness: { redis: up, mongo: up } }) };
}

describe('request logging', () => {
  it('skips health checks, which arrive every few seconds', async () => {
    const { lines, app } = setup();
    await request(app).get('/health');
    expect(lines).toEqual([]);
    await request(app).get('/ready');
    expect(lines).toHaveLength(1);
  });

  it('keeps credentials out of the logs', async () => {
    const { lines, app } = setup();
    await request(app)
      .get('/ready')
      .set('Cookie', 'access=cookie-secret')
      .set('Authorization', 'Bearer header-secret');
    expect(lines.join('')).not.toMatch(/cookie-secret|header-secret/);
  });
});
