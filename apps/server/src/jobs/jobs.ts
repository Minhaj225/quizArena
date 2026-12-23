import { Queue, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { atMost } from '../atMost.js';
import type { Logger } from '../logger.js';

const DAY_SEC = 86_400;
/** Longer than any save takes. One that hangs is taken over by the other replica. */
const FINISH_MS = 5000;

type GameJob = { gameId: string };

export type JobTiming = {
  sweepEveryMs?: number;
  /** How long a job stays with a replica that died. */
  lockMs?: number;
  /** Wait before the second attempt. Doubles with each one after that. */
  retryMs?: number | undefined;
};

export type Jobs = {
  /** Saves a finished game soon. Call only while it is not saved. */
  persist: (gameId: string) => Promise<void>;
  /** Starts the save of every finished game that is not saved and has no job at work. */
  sweep: () => Promise<void>;
  /** Takes no new jobs and, unless forced, gives the running ones a moment to finish. */
  close: (opts?: { force?: boolean }) => Promise<void>;
};

/**
 * What happens after a game (PLAN.md D8). A job is the fast way to a saved game, but not a safe
 * one: the replica can die before it adds the job, and the attempts of a job run out. So every
 * replica also looks regularly for games that are still not saved.
 */
export function createJobs(
  deps: {
    redis: Redis;
    logger: Logger;
    /** Separates test files and a dev server that share one Redis. */
    prefix?: string;
    saveGame: (gameId: string) => Promise<void>;
    unsaved: () => Promise<string[]>;
  } & JobTiming,
): Jobs {
  const { redis, logger, prefix = 'bull', saveGame, unsaved } = deps;
  const { sweepEveryMs = 30_000, lockMs = 10_000, retryMs = 2000 } = deps;
  const connection = { connection: redis, prefix };
  const keep = { removeOnComplete: { age: DAY_SEC }, removeOnFail: { age: 7 * DAY_SEC } };
  const taking = { ...connection, lockDuration: lockMs, stalledInterval: lockMs };

  const saves = new Queue<GameJob>('game-persist', {
    ...connection,
    defaultJobOptions: {
      ...keep,
      attempts: 8,
      backoff: { type: 'exponential', delay: retryMs },
    },
  });
  const saver = new Worker<GameJob>('game-persist', ({ data }) => saveGame(data.gameId), taking);

  saves.on('error', (err) => logger.warn({ err }, 'save queue error'));
  saver.on('error', (err) => logger.warn({ err }, 'save worker error'));
  saver.on('failed', (job: Job<GameJob> | undefined, err) =>
    logger.error({ err, ...job?.data, attempt: job?.attemptsMade }, 'saving a game failed'),
  );

  async function persist(gameId: string): Promise<void> {
    const jobId = `${gameId}-persist`;
    const existing = await saves.getJob(jobId);
    // BullMQ ignores a new job while an old one with the same id is kept.
    if ((await existing?.isFailed()) || (await existing?.isCompleted())) await existing?.remove();
    await saves.add('persist-game', { gameId }, { jobId });
  }

  let sweeping: Promise<void> | undefined;
  async function sweepOnce(): Promise<void> {
    try {
      for (const gameId of await unsaved()) await persist(gameId);
    } catch (err) {
      logger.warn({ err }, 'looking for unsaved games failed');
    }
  }
  // One at a time: without Redis it waits, and further ones would pile up behind it.
  const sweep = () => (sweeping ??= sweepOnce().finally(() => (sweeping = undefined)));
  const timer = setInterval(() => void sweep(), sweepEveryMs);
  void sweep();

  return {
    persist,
    sweep,
    async close({ force = false } = {}) {
      clearInterval(timer);
      await atMost(force ? 0 : FINISH_MS, saver.close(force));
      await saves.close();
    },
  };
}
