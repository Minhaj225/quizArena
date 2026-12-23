import http from 'node:http';
import { NAMESPACES } from '@quizarena/shared';
import type { Redis } from 'ioredis';
import { atMost } from './atMost.js';
import type { Config } from './config.js';
import { createGameService } from './game/gameService.js';
import { createGameStore } from './game/gameStore.js';
import { createTimers } from './game/timers.js';
import { createApi } from './http/api.js';
import { createApp } from './http/app.js';
import { createMailer, type Mailer } from './infra/mailer.js';
import { createRedis } from './infra/redis.js';
import { createJobs, type JobTiming } from './jobs/jobs.js';
import type { Logger } from './logger.js';
import { createMetrics } from './metrics.js';
import { createSendReport } from './results/report.js';
import { createSaveGame } from './results/saveGame.js';
import { createBroadcaster } from './socket/broadcaster.js';
import { createIo, registerNamespaces } from './socket/server.js';

/** Closing waits for every client to confirm, which a sleeping phone does not do. */
const SAY_GOODBYE_MS = 3000;

/** QUIT waits for a reply, which never comes while disconnected. */
async function closeRedis(redis: Redis): Promise<void> {
  if (redis.status === 'ready') await redis.quit();
  else redis.disconnect();
}

/** One replica: HTTP, sockets, timers and jobs on the same port and Redis. Does not listen yet. */
export function createBackend(deps: {
  config: Config;
  logger: Logger;
  mongoReady: () => Promise<boolean>;
  /** Only replicas of the same group share games. Separates tests that share one Redis. */
  group?: string;
  /** Replaces saving to MongoDB, for tests without one. */
  saveGame?: (gameId: string) => Promise<void>;
  mailer?: Mailer;
  jobTiming?: JobTiming;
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
  const store = createGameStore(pub, group ? { group } : {});
  const mailer = deps.mailer ?? createMailer(config, logger);
  const saveGame =
    deps.saveGame ?? createSaveGame({ store, logger, onSaved: (gameId) => jobs.report(gameId) });
  const jobs = createJobs({
    redis: pub,
    logger,
    ...(group ? { prefix: group } : {}),
    saveGame,
    sendReport: createSendReport({ mailer, appUrl: config.appUrl, logger }),
    unsaved: async () => (await store.activeGames()).unsaved,
    ...deps.jobTiming,
  });
  const service = createGameService({
    store,
    timers,
    gameEnded: jobs.persist,
    out: createBroadcaster(io),
    logger,
  });
  const metrics = createMetrics({
    config,
    logger,
    sockets: () => ({
      play: io.of(NAMESPACES.play).sockets.size,
      host: io.of(NAMESPACES.host).sockets.size,
    }),
    games: async () => {
      const { running, unsaved } = await store.activeGames();
      return { running: running.length, unsaved: unsaved.length };
    },
    queues: async () => {
      const [timer, others] = await Promise.all([timers.counts(), jobs.counts()]);
      return { ...timer, ...others };
    },
  });
  registerNamespaces(io, {
    ...{ config, logger, redis: pub, service },
    onAnswer: metrics.answered,
  });

  const app = createApp({
    config,
    logger,
    metrics,
    readiness: { redis: () => pub.ping().then((r) => r === 'PONG'), mongo: mongoReady },
    api: createApi({
      ...{ config, redis: pub, store },
      reports: {
        enabled: mailer.enabled,
        send: (gameId) => jobs.report(gameId, { again: true }),
      },
    }),
  });
  const server = http.createServer(app);
  // After the app: socket.io takes its own requests away from the handlers that exist by then.
  io.attach(server);

  return {
    server,
    io,
    timers,
    jobs,
    redis: [pub, sub],
    /** In this order: a job that is running still needs sockets and Redis. */
    closeSteps: [
      {
        name: 'http-stop-accepting',
        // Not awaited: open WebSockets keep the server "draining" until socket.io closes them.
        run: () => {
          server.close();
          return Promise.resolve();
        },
      },
      { name: 'jobs', run: () => Promise.all([timers.close(), jobs.close()]).then(() => {}) },
      { name: 'socket.io', run: () => atMost(SAY_GOODBYE_MS, io.close()) },
      { name: 'redis', run: () => Promise.all([closeRedis(pub), closeRedis(sub)]).then(() => {}) },
    ],
  };
}
