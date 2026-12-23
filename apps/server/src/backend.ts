import http from 'node:http';
import type { Redis } from 'ioredis';
import type { Config } from './config.js';
import { createGameService } from './game/gameService.js';
import { createGameStore } from './game/gameStore.js';
import { createTimers } from './game/timers.js';
import { createApi } from './http/api.js';
import { createApp } from './http/app.js';
import { createRedis } from './infra/redis.js';
import type { Logger } from './logger.js';
import { createBroadcaster } from './socket/broadcaster.js';
import { createIo, registerNamespaces } from './socket/server.js';

/** Closing waits for every client to confirm, which a sleeping phone does not do. */
const SAY_GOODBYE_MS = 3000;

/** QUIT waits for a reply, which never comes while disconnected. */
async function closeRedis(redis: Redis): Promise<void> {
  if (redis.status === 'ready') await redis.quit();
  else redis.disconnect();
}

/** Waits for `work`, but not for ever. */
async function atMost(ms: number, work: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

/** One replica: HTTP, sockets and timers on the same port and Redis. Does not listen yet. */
export function createBackend(deps: {
  config: Config;
  logger: Logger;
  mongoReady: () => Promise<boolean>;
  /** Only replicas of the same group share games. Separates tests that share one Redis. */
  group?: string;
}) {
  const { config, logger, mongoReady, group } = deps;
  const pub = createRedis(config.redisUrl, config.redisPassword, logger);
  const sub = createRedis(config.redisUrl, config.redisPassword, logger);
  // The socket.io adapter does not look at the result, so a failure would be nobody's to handle.
  const publish = pub.publish.bind(pub);
  pub.publish = async (channel: string | Buffer, message: string | Buffer) => {
    try {
      return await publish(channel, message);
    } catch (err) {
      logger.debug({ err }, 'message to the other replicas was lost');
      return 0;
    }
  };

  const io = createIo({ config, pub, sub, ...(group ? { channelPrefix: group } : {}) });
  const timers = createTimers({
    redis: pub,
    logger,
    ...(group ? { prefix: group } : {}),
    onDue: (gameId, qIndex) => service.onDue(gameId, qIndex),
  });
  const service = createGameService({
    store: createGameStore(pub),
    timers,
    out: createBroadcaster(io),
    logger,
  });
  registerNamespaces(io, { config, logger, redis: pub, service });

  const app = createApp({
    config,
    logger,
    readiness: { redis: () => pub.ping().then((r) => r === 'PONG'), mongo: mongoReady },
    api: createApi({ config, redis: pub }),
  });
  const server = http.createServer(app);
  // After the app: socket.io takes its own requests away from the handlers that exist by then.
  io.attach(server);

  return {
    server,
    io,
    timers,
    redis: [pub, sub],
    /** In this order: a timer job that is running still needs sockets and Redis. */
    closeSteps: [
      {
        name: 'http-stop-accepting',
        // Not awaited: open WebSockets keep the server "draining" until socket.io closes them.
        run: () => {
          server.close();
          return Promise.resolve();
        },
      },
      { name: 'timers', run: () => timers.close() },
      { name: 'socket.io', run: () => atMost(SAY_GOODBYE_MS, io.close()) },
      { name: 'redis', run: () => Promise.all([closeRedis(pub), closeRedis(sub)]).then(() => {}) },
    ],
  };
}
