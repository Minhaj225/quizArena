import { setTimeout as sleep } from 'node:timers/promises';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { createRedis } from '../src/infra/redis.js';

describe('createRedis', () => {
  it('logs connection errors instead of throwing', async () => {
    const logger = pino({ level: 'silent' });
    const warn = vi.spyOn(logger, 'warn');
    const redis = createRedis('redis://127.0.0.1:1', undefined, logger);
    await sleep(300);
    expect(warn).toHaveBeenCalled();
    redis.disconnect();
  });
});
