import { Queue, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { atMost } from '../atMost.js';
import { PermanentMailError } from '../infra/mailer.js';
import type { Logger } from '../logger.js';
import type { QueueCounts } from '../metrics.js';
import { countJobs } from './countJobs.js';

const DAY_SEC = 86_400;
/** Longer than a save or an email takes. One that hangs is taken over by the other replica. */
const FINISH_MS = 5000;

type GameJob = { gameId: string };
/** `key` tells Resend whether this is the same email again or a new one. */
type ReportJob = GameJob & { key: string };

export type JobTiming = {
  sweepEveryMs?: number;
  /** How long a job stays with a replica that died. */
  lockMs?: number;
  /** Wait before the second attempt. Doubles with each one after that. */
  retryMs?: number | undefined;
  reportRetryMs?: number | undefined;
};

export type Jobs = {
  /** Saves a finished game soon. Call only while it is not saved. */
  persist: (gameId: string) => Promise<void>;
  /** Emails the results of a saved game to its host: once, unless asked to send them `again`. */
  report: (gameId: string, opts?: { again: true }) => Promise<void>;
  /** Starts the save of every finished game that is not saved and has no job at work. */
  sweep: () => Promise<void>;
  counts: () => Promise<Record<string, QueueCounts>>;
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
    sendReport: (job: ReportJob) => Promise<void>;
  } & JobTiming,
): Jobs {
  const { redis, logger, prefix = 'bull', saveGame, unsaved, sendReport } = deps;
  const { sweepEveryMs = 30_000, lockMs = 10_000 } = deps;
  const { retryMs = 2000, reportRetryMs = 30_000 } = deps;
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

  const emails = new Queue<ReportJob>('email', {
    ...connection,
    defaultJobOptions: {
      ...keep,
      attempts: 5,
      backoff: { type: 'exponential', delay: reportRetryMs },
    },
  });
  const sender = new Worker<ReportJob>(
    'email',
    ({ data }) =>
      sendReport(data).catch((err: unknown) => {
        throw err instanceof PermanentMailError ? new UnrecoverableError(err.message) : err;
      }),
    // Resend refuses more than a few requests per second.
    { ...taking, limiter: { max: 2, duration: 1000 } },
  );
  emails.on('error', (err) => logger.warn({ err }, 'email queue error'));
  sender.on('error', (err) => logger.warn({ err }, 'email worker error'));
  sender.on('failed', (job, err) =>
    logger.error({ err, ...job?.data, attempt: job?.attemptsMade }, 'sending a report failed'),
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
    async report(gameId, opts) {
      const suffix = opts?.again ? `-${Date.now()}` : '';
      const job = { gameId, key: `report-${gameId}${suffix}` };
      await emails.add('email-report', job, { jobId: `${gameId}-report${suffix}` });
    },
    sweep,
    async counts() {
      const [persisting, mailing] = await Promise.all([countJobs(saves), countJobs(emails)]);
      return { 'game-persist': persisting, email: mailing };
    },
    async close({ force = false } = {}) {
      clearInterval(timer);
      const stopped = Promise.all([saver.close(force), sender.close(force)]);
      await atMost(force ? 0 : FINISH_MS, stopped);
      await Promise.all([saves.close(), emails.close()]);
    },
  };
}
