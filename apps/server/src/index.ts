import http from 'node:http';
import type { Redis } from 'ioredis';
import mongoose from 'mongoose';
import { ConfigError, loadConfig, type Config } from './config.js';
import { createApi } from './http/api.js';
import { createApp } from './http/app.js';
import { connectMongo, mongoReady } from './infra/mongo.js';
import { createRedis } from './infra/redis.js';
import { createLogger } from './logger.js';
import { createShutdown } from './shutdown.js';
import { createSocketServer } from './socket/server.js';

const MONGO_RETRY_MS = 5000;

function readConfig(): Config {
  try {
    return loadConfig(process.env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    console.error(err.message);
    process.exit(1);
  }
}

const config = readConfig();
const logger = createLogger(config);
const pub = createRedis(config.redisUrl, config.redisPassword, logger);
const sub = createRedis(config.redisUrl, config.redisPassword, logger);
process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled rejection'));

const app = createApp({
  config,
  logger,
  readiness: { redis: () => pub.ping().then((r) => r === 'PONG'), mongo: mongoReady },
  api: createApi({ config, redis: pub }),
});
const server = http.createServer(app);
const io = createSocketServer(server, { config, logger, pub, sub });

// Not fatal and not awaited: /ready reports the state. The driver reconnects by itself once it has
// connected, but a failed first attempt has to be retried here.
let shuttingDown = false;
let mongoRetry: NodeJS.Timeout | undefined;
function connectMongoWithRetry(): void {
  connectMongo(config.mongodbUri, logger).catch((err: unknown) => {
    logger.error({ err }, 'mongo connection failed');
    if (!shuttingDown) mongoRetry = setTimeout(connectMongoWithRetry, MONGO_RETRY_MS);
  });
}
connectMongoWithRetry();

/** QUIT waits for a reply, which never comes while disconnected. */
async function closeRedis(redis: Redis): Promise<void> {
  if (redis.status === 'ready') await redis.quit();
  else redis.disconnect();
}

const shutdown = createShutdown({
  logger,
  hardTimeoutMs: 15_000,
  exit: (code) => process.exit(code),
  steps: [
    {
      name: 'http-stop-accepting',
      // Not awaited: open WebSockets keep the server "draining" until socket.io closes them.
      run: () => {
        shuttingDown = true;
        clearTimeout(mongoRetry);
        server.close();
        return Promise.resolve();
      },
    },
    { name: 'socket.io', run: () => io.close() },
    { name: 'redis', run: () => Promise.all([closeRedis(pub), closeRedis(sub)]).then(() => {}) },
    { name: 'mongo', run: () => mongoose.disconnect() },
  ],
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => void shutdown());
}

server.listen(config.port, () => logger.info({ port: config.port }, 'server listening'));
