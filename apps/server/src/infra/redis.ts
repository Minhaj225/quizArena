import { Redis } from 'ioredis';
import type { Logger } from '../logger.js';

/** Never throws on connection problems: ioredis keeps retrying and /ready reports the state. */
export function createRedis(url: string, password: string | undefined, logger: Logger): Redis {
  const redis = new Redis(url, {
    ...(password ? { password } : {}),
    maxRetriesPerRequest: null, // required by BullMQ
  });
  redis.on('error', (err) => logger.warn({ err }, 'redis error'));
  return redis;
}
