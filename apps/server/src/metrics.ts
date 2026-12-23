import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { Ack } from '@quizarena/shared';
import type { Config } from './config.js';
import type { Logger } from './logger.js';

/** The jobs in a queue. */
export type QueueCounts = { waiting: number; active: number; delayed: number; failed: number };

export type MetricsResponse = {
  instance: string;
  version: string;
  uptimeSec: number;
  /** Connected to this replica. */
  sockets: { play: number; host: number };
  /** Since the previous request to this replica. */
  eventLoopLagP99Ms: number;
  heapUsedMb: number;
  rssMb: number;
  /** Handled by this replica since it started. */
  answers: { accepted: number; duplicate: number; rejected: Record<string, number> };
  /** Shared by all replicas, like the queues. Null when Redis does not answer. */
  games: { running: number; unsaved: number } | null;
  queues: Record<string, QueueCounts> | null;
};

export type Metrics = {
  answered: (ack: Ack<object>) => void;
  read: () => Promise<MetricsResponse>;
};

const REDIS_TIMEOUT_MS = 2000;
const RESOLUTION_MS = 10;

const toMb = (bytes: number) => Math.round(bytes / 1024 / 1024);

/** Without Redis, its client holds commands back for as long as the outage lasts. */
async function orNull<T>(value: Promise<T>, logger: Logger): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, REDIS_TIMEOUT_MS, null);
  });
  try {
    return await Promise.race([value, timeout]);
  } catch (err) {
    logger.warn({ err }, 'metrics from Redis are missing');
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function createMetrics(deps: {
  config: Pick<Config, 'instanceId' | 'gitSha'>;
  logger: Logger;
  sockets: () => MetricsResponse['sockets'];
  games: () => Promise<NonNullable<MetricsResponse['games']>>;
  queues: () => Promise<Record<string, QueueCounts>>;
}): Metrics {
  const { config, logger } = deps;
  const answers: MetricsResponse['answers'] = { accepted: 0, duplicate: 0, rejected: {} };
  const loop = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
  loop.enable();

  return {
    answered(ack) {
      if (!ack.ok) answers.rejected[ack.code] = (answers.rejected[ack.code] ?? 0) + 1;
      else if ('duplicate' in ack.data) answers.duplicate += 1;
      else answers.accepted += 1;
    },

    async read() {
      // The histogram has the time between two ticks, which is never less than the resolution.
      const lagMs = Math.max(0, loop.percentile(99) / 1e6 - RESOLUTION_MS);
      loop.reset();
      const [games, queues] = await Promise.all([
        orNull(deps.games(), logger),
        orNull(deps.queues(), logger),
      ]);
      const { heapUsed, rss } = process.memoryUsage();
      return {
        instance: config.instanceId,
        version: config.gitSha,
        uptimeSec: Math.round(process.uptime()),
        sockets: deps.sockets(),
        eventLoopLagP99Ms: Math.round(lagMs * 10) / 10,
        heapUsedMb: toMb(heapUsed),
        rssMb: toMb(rss),
        answers,
        games,
        queues,
      };
    },
  };
}
