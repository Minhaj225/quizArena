import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { pino } from 'pino';
import type { Server } from 'socket.io';
import { loadConfig } from '../../src/config.js';
import { createApp } from '../../src/http/app.js';
import { createRedis } from '../../src/infra/redis.js';
import { createSocketServer } from '../../src/socket/server.js';

export const TEST_REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';

export async function startInstance(opts: {
  instanceId: string;
  redisUrl: string;
}): Promise<{ url: string; io: Server; close: () => Promise<void> }> {
  const config = loadConfig({
    NODE_ENV: 'test',
    INSTANCE_ID: opts.instanceId,
    MONGODB_URI: 'mongodb://unused',
    REDIS_URL: opts.redisUrl,
    CORS_ORIGIN: 'http://localhost:5173',
    JWT_ACCESS_SECRET: 'x'.repeat(32),
  });
  const logger = pino({ level: 'silent' });
  const pub = createRedis(config.redisUrl, config.redisPassword, logger);
  const sub = createRedis(config.redisUrl, config.redisPassword, logger);
  const up = () => Promise.resolve(true);
  const server = http.createServer(
    createApp({ config, logger, readiness: { redis: up, mongo: up } }),
  );
  const io = createSocketServer(server, { config, logger, pub, sub });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    io,
    close: async () => {
      await io.close();
      await Promise.all([pub.quit(), sub.quit()]);
    },
  };
}
