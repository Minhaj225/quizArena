import type { AddressInfo, Socket } from 'node:net';
import { pino } from 'pino';
import type { Server } from 'socket.io';
import { signAccessToken } from '../../src/auth/accessToken.js';
import { createBackend } from '../../src/backend.js';
import { loadConfig } from '../../src/config.js';
import type { Mailer } from '../../src/infra/mailer.js';
import type { JobTiming } from '../../src/jobs/jobs.js';

export const TEST_REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';

/** One replica. Without MongoDB, unless it gets a `saveGame` that uses it, or a `mailer`. */
export async function startInstance(opts: {
  instanceId: string;
  redisUrl: string;
  /** Keeps parallel test files apart. Replicas of one game need the same. */
  group?: string;
  saveGame?: (gameId: string) => Promise<void>;
  jobTiming?: JobTiming;
  /** Saves games for real and sends the reports with this. */
  mailer?: Mailer;
  env?: NodeJS.ProcessEnv;
}): Promise<{
  url: string;
  io: Server;
  channelPrefix: string;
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
    ...opts.env,
  });
  const group = opts.group ?? `test-${opts.instanceId}-${process.pid}`;
  const backend = createBackend({
    config,
    logger: pino({ level: 'silent' }),
    mongoReady: () => Promise.resolve(true),
    group,
    ...(opts.mailer
      ? { mailer: opts.mailer }
      : { saveGame: opts.saveGame ?? (() => Promise.resolve()) }),
    ...(opts.jobTiming ? { jobTiming: opts.jobTiming } : {}),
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
    channelPrefix: group,
    cookieFor: async (userId) => `access=${await signAccessToken(userId, config)}`,
    close: async () => {
      for (const { run } of backend.closeSteps) await run();
    },
    kill: async () => {
      connections.forEach((socket) => socket.destroy());
      backend.server.close();
      await Promise.all([
        backend.timers.close({ force: true }),
        backend.jobs.close({ force: true }),
      ]);
      backend.redis.forEach((redis) => {
        // Whatever is still being sent is lost, and nobody is left to hear about it.
        redis.publish = () => Promise.resolve(0);
        redis.disconnect();
      });
    },
  };
}
