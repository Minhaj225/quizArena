import type { AddressInfo, Socket } from 'node:net';
import { pino } from 'pino';
import type { Server } from 'socket.io';
import { signAccessToken } from '../../src/auth/accessToken.js';
import { createBackend } from '../../src/backend.js';
import { loadConfig } from '../../src/config.js';

export const TEST_REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';

/** One replica, without MongoDB. */
export async function startInstance(opts: {
  instanceId: string;
  redisUrl: string;
  /** Keeps the timers of parallel test files apart. Replicas of one test need the same. */
  queuePrefix?: string;
}): Promise<{
  url: string;
  io: Server;
  cookieFor: (userId: string) => Promise<string>;
  close: () => Promise<void>;
  /** Like a crash: all connections drop at once and nothing is tidied up. */
  kill: () => Promise<void>;
}> {
  const config = loadConfig({
    NODE_ENV: 'test',
    INSTANCE_ID: opts.instanceId,
    MONGODB_URI: 'mongodb://unused',
    REDIS_URL: opts.redisUrl,
    CORS_ORIGIN: 'http://localhost:5173',
    JWT_ACCESS_SECRET: 'x'.repeat(32),
    TRUST_PROXY: '1',
  });
  const backend = createBackend({
    config,
    logger: pino({ level: 'silent' }),
    mongoReady: () => Promise.resolve(true),
    queuePrefix: opts.queuePrefix ?? `test-${opts.instanceId}-${process.pid}`,
  });
  const connections = new Set<Socket>();
  backend.server.on('connection', (socket: Socket) => {
    connections.add(socket);
    socket.on('close', () => connections.delete(socket));
  });
  await new Promise<void>((resolve) => backend.server.listen(0, '127.0.0.1', resolve));
  const { port } = backend.server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    io: backend.io,
    cookieFor: async (userId) => `access=${await signAccessToken(userId, config)}`,
    close: async () => {
      for (const { run } of backend.closeSteps) await run();
    },
    kill: async () => {
      backend.redis.forEach((redis) => redis.disconnect());
      connections.forEach((socket) => socket.destroy());
      await Promise.allSettled([backend.timers.close({ force: true }), backend.io.close()]);
    },
  };
}
