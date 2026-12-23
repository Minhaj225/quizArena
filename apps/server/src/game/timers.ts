import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { countJobs } from '../jobs/countJobs.js';
import type { Logger } from '../logger.js';
import type { QueueCounts } from '../metrics.js';

const QUEUE = 'game-timers';
type CloseJob = { gameId: string; qIndex: number };

export type Timers = {
  /** Closes the question after `delayMs`. Does nothing when a timer for it exists. */
  schedule: (gameId: string, qIndex: number, delayMs: number) => Promise<void>;
  closeNow: (gameId: string, qIndex: number) => Promise<void>;
  counts: () => Promise<Record<string, QueueCounts>>;
  /** Takes no new jobs and, unless forced, finishes the running one. */
  close: (opts?: { force?: boolean }) => Promise<void>;
};

/**
 * Question timers as delayed jobs in Redis, so that they outlive the replica that started them
 * (PLAN.md D3). `prefix` separates test files and a dev server that share one Redis.
 */
export function createTimers(deps: {
  redis: Redis;
  logger: Logger;
  prefix?: string;
  onDue: (gameId: string, qIndex: number) => Promise<void>;
}): Timers {
  const { redis, logger, prefix = 'bull', onDue } = deps;
  const queue = new Queue<CloseJob>(QUEUE, {
    connection: redis,
    prefix,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 200 },
      // BullMQ ignores a new job while a finished one with the same id is kept.
      removeOnComplete: true,
      removeOnFail: { age: 7 * 86_400 },
    },
  });
  const worker = new Worker<CloseJob>(QUEUE, ({ data }) => onDue(data.gameId, data.qIndex), {
    connection: redis,
    prefix,
    concurrency: 20,
    // A job held by a replica that died is given to another one after this time.
    lockDuration: 5000,
    stalledInterval: 5000,
  });
  queue.on('error', (err) => logger.warn({ err }, 'timer queue error'));
  worker.on('error', (err) => logger.warn({ err }, 'timer worker error'));
  worker.on('failed', (job, err) => logger.error({ err, ...job?.data }, 'close-question failed'));

  // Not with colons as in PLAN.md D8: BullMQ refuses most ids that contain one.
  const jobId = (gameId: string, qIndex: number) => `${gameId}-${qIndex}-close`;

  async function schedule(gameId: string, qIndex: number, delayMs: number): Promise<void> {
    const options = { jobId: jobId(gameId, qIndex), delay: Math.max(0, delayMs) };
    // A failed job is kept for a week, and would silently take the place of the new one.
    const existing = await queue.getJob(options.jobId);
    if (await existing?.isFailed()) await existing?.remove();
    await queue.add('close-question', { gameId, qIndex }, options);
  }

  return {
    schedule,
    async closeNow(gameId, qIndex) {
      const job = await queue.getJob(jobId(gameId, qIndex));
      const state = await job?.getState();
      if (!job || state === 'unknown') return schedule(gameId, qIndex, 0);
      if (state === 'failed') return job.retry();
      if (state !== 'delayed') return; // about to run
      try {
        await job.promote();
      } catch (err) {
        // Its time came, or another replica promoted it, since the check above.
        logger.debug({ err, gameId, qIndex }, 'timer was not promoted');
      }
    },
    counts: async () => ({ [QUEUE]: await countJobs(queue) }),
    async close({ force = false } = {}) {
      await worker.close(force);
      await queue.close();
    },
  };
}
