import { ErrorCode } from '@quizarena/shared';
import type { Response } from 'express';
import type { Redis } from 'ioredis';
import { RateLimiterMemory, RateLimiterRedis, RateLimiterRes } from 'rate-limiter-flexible';
import { HttpError } from '../errors.js';

export type RateLimit = {
  /** Counts one attempt. Returns how many ms to wait when there were too many, else null. */
  take: (key: string) => Promise<number | null>;
  /** Counts one request, or throws a 429. */
  hit: (key: string, res: Response) => Promise<void>;
  reset: (key: string) => Promise<void>;
};

export const TOO_MANY_ATTEMPTS = 'Too many attempts. Wait a moment and try again.';

/** Counts in Redis, which both replicas share, and in this process while Redis is down. */
export function createRateLimit(
  redis: Redis,
  opts: { name: string; points: number; perSec: number },
): RateLimit {
  const limits = { keyPrefix: `rl:${opts.name}`, points: opts.points, duration: opts.perSec };
  const memory = new RateLimiterMemory(limits);
  const limiter = new RateLimiterRedis({
    ...limits,
    storeClient: redis,
    // Otherwise commands queue until Redis is back, and the request hangs.
    rejectIfRedisNotReady: true,
    insuranceLimiter: memory,
  });
  async function take(key: string): Promise<number | null> {
    try {
      await limiter.consume(key);
      return null;
    } catch (err) {
      if (err instanceof RateLimiterRes) return err.msBeforeNext;
      throw err;
    }
  }
  return {
    take,
    async hit(key, res) {
      const waitMs = await take(key);
      if (waitMs === null) return;
      res.setHeader('Retry-After', Math.max(1, Math.ceil(waitMs / 1000)));
      throw new HttpError(429, ErrorCode.RATE_LIMITED, TOO_MANY_ATTEMPTS);
    },
    async reset(key) {
      await memory.delete(key);
      // Unlike consume(), delete() queues while Redis is down and would never answer. The request
      // does not depend on it, so it is not awaited either; commands still run in order.
      if (redis.status === 'ready') limiter.delete(key).catch(() => {});
    },
  };
}
