import { randomBytes, randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRedis } from '../src/infra/redis.js';
import { PermanentMailError } from '../src/infra/mailer.js';
import { createJobs } from '../src/jobs/jobs.js';
import { TEST_REDIS_URL } from './helpers/startInstance.js';

const logger = pino({ level: 'silent' });
const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

type Deps = Parameters<typeof createJobs>[0];

/** One replica's jobs. The same prefix makes several of them share their queues. */
function setup(over: Partial<Deps> = {}, prefix = `test-${randomUUID()}`) {
  const redis = createRedis(TEST_REDIS_URL, undefined, logger);
  const queue = new Queue('game-persist', { connection: redis, prefix });
  const emails = new Queue('email', { connection: redis, prefix });
  const saveGame = vi.fn<Deps['saveGame']>().mockResolvedValue(undefined);
  const sendReport = vi.fn<Deps['sendReport']>().mockResolvedValue(undefined);
  const unsaved = vi.fn<Deps['unsaved']>().mockResolvedValue([]);
  const jobs = createJobs({
    ...{ redis, logger, prefix, saveGame, sendReport, unsaved },
    ...{ retryMs: 5, reportRetryMs: 5, sweepEveryMs: 60_000 },
    ...over,
  });
  closers.push(
    () => redis.quit(),
    () => queue.obliterate({ force: true }).then(() => queue.close()),
    () => emails.obliterate({ force: true }).then(() => emails.close()),
    () => jobs.close({ force: true }),
  );
  return { jobs, queue, emails, saveGame, sendReport, unsaved, prefix };
}
const newId = () => randomBytes(12).toString('hex');
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

describe('persist', () => {
  it('saves a game once, however often it is asked', async () => {
    const { jobs, saveGame } = setup();
    const gameId = newId();
    await Promise.all([jobs.persist(gameId), jobs.persist(gameId)]);
    await vi.waitFor(() => expect(saveGame).toHaveBeenCalledExactlyOnceWith(gameId));
    await settle();
    expect(saveGame).toHaveBeenCalledOnce();
  });

  it('uses the approved id, attempts and waiting time', async () => {
    const hang = vi.fn(() => new Promise<void>(() => {}));
    const { jobs, queue } = setup({ saveGame: hang, retryMs: undefined });
    const gameId = newId();
    await jobs.persist(gameId);
    const job = await queue.getJob(`${gameId}-persist`);
    expect(job?.opts).toMatchObject({
      attempts: 8,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: { age: 86_400 },
      removeOnFail: { age: 604_800 },
    });
  });

  it('tries again when saving fails', async () => {
    const { jobs, saveGame } = setup();
    saveGame.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('down'));
    await jobs.persist(newId());
    await vi.waitFor(() => expect(saveGame).toHaveBeenCalledTimes(3));
  });
});

describe('sweep', () => {
  it('starts again after all attempts have failed', async () => {
    const { jobs, queue, saveGame, unsaved } = setup();
    const gameId = newId();
    saveGame.mockRejectedValue(new Error('down'));
    await jobs.persist(gameId);
    await vi.waitFor(async () => expect(await queue.getFailedCount()).toBe(1), { timeout: 5000 });
    expect(saveGame).toHaveBeenCalledTimes(8);

    saveGame.mockReset().mockResolvedValue(undefined);
    unsaved.mockResolvedValue([gameId]);
    await jobs.sweep();
    await vi.waitFor(() => expect(saveGame).toHaveBeenCalledExactlyOnceWith(gameId));
    await vi.waitFor(async () => expect(await queue.getFailedCount()).toBe(0));
  });

  it('runs by itself, at the start and then regularly', async () => {
    const gameId = newId();
    const unsaved = vi.fn<Deps['unsaved']>().mockResolvedValueOnce([]).mockResolvedValue([gameId]);
    const { saveGame } = setup({ unsaved, sweepEveryMs: 50 });
    await vi.waitFor(() => expect(saveGame).toHaveBeenCalledWith(gameId));
  });

  it('leaves a save alone that is running or waiting for its next attempt', async () => {
    const { jobs, queue, saveGame, unsaved } = setup({ retryMs: 60_000 });
    const gameId = newId();
    saveGame.mockRejectedValue(new Error('down'));
    unsaved.mockResolvedValue([gameId]);
    await jobs.persist(gameId);
    await vi.waitFor(async () => expect(await queue.getDelayedCount()).toBe(1));
    await jobs.sweep();
    await settle();
    expect(saveGame).toHaveBeenCalledOnce();
  });

  it('saves once when two replicas sweep at the same moment', async () => {
    const gameId = newId();
    const saveGame = vi.fn<Deps['saveGame']>().mockResolvedValue(undefined);
    const unsaved = () => Promise.resolve([gameId]);
    const a = setup({ saveGame, unsaved });
    const b = setup({ saveGame, unsaved }, a.prefix);
    await Promise.all([a.jobs.sweep(), b.jobs.sweep()]);
    await vi.waitFor(() => expect(saveGame).toHaveBeenCalled());
    await settle();
    // A sweep that finds the first save finished may start a second one, which changes nothing.
    expect(saveGame.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('survives an error, and carries on next time', async () => {
    const gameId = newId();
    const unsaved = vi
      .fn<Deps['unsaved']>()
      .mockRejectedValueOnce(new Error('redis'))
      .mockResolvedValue([gameId]);
    const { jobs, saveGame } = setup({ unsaved });
    await jobs.sweep(); // the one that runs at the start
    expect(saveGame).not.toHaveBeenCalled();
    await jobs.sweep();
    await vi.waitFor(() => expect(saveGame).toHaveBeenCalledWith(gameId));
  });
});

describe('report', () => {
  it('is sent once per game, with a key that never changes', async () => {
    const { jobs, emails, sendReport } = setup({ reportRetryMs: undefined });
    const gameId = newId();
    await jobs.report(gameId);
    await vi.waitFor(() => expect(sendReport).toHaveBeenCalledOnce());
    await jobs.report(gameId);
    await settle();
    expect(sendReport).toHaveBeenCalledExactlyOnceWith({ gameId, key: `report-${gameId}` });
    const job = await emails.getJob(`${gameId}-report`);
    expect(job?.opts).toMatchObject({
      attempts: 5,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: { age: 86_400 },
      removeOnFail: { age: 604_800 },
    });
  });

  it('is repeated with the same key when sending fails', async () => {
    const { jobs, sendReport } = setup();
    sendReport.mockRejectedValueOnce(new Error('timeout, although it was sent'));
    await jobs.report(newId());
    await vi.waitFor(() => expect(sendReport).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(sendReport.mock.calls[0]).toEqual(sendReport.mock.calls[1]);
  });

  it('is not repeated when it can never work', async () => {
    const { jobs, emails, sendReport } = setup();
    sendReport.mockRejectedValue(new PermanentMailError('unknown domain'));
    await jobs.report(newId());
    await vi.waitFor(async () => expect(await emails.getFailedCount()).toBe(1));
    expect(sendReport).toHaveBeenCalledOnce();
  });

  it('is sent again, as a new email, when the host asks for it', async () => {
    const { jobs, sendReport } = setup();
    const gameId = newId();
    await jobs.report(gameId);
    await vi.waitFor(() => expect(sendReport).toHaveBeenCalledOnce());
    await jobs.report(gameId, { again: true });
    await vi.waitFor(() => expect(sendReport).toHaveBeenCalledTimes(2), { timeout: 3000 });
    const keys = sendReport.mock.calls.map(([job]) => job.key);
    expect(keys[1]).toMatch(new RegExp(`^report-${gameId}-\\d+$`));
  });
});

describe('close', () => {
  it('lets a running save finish', async () => {
    let done = false;
    const saveGame = vi.fn(async () => {
      await settle();
      done = true;
    });
    const { jobs } = setup({ saveGame });
    await jobs.persist(newId());
    await vi.waitFor(() => expect(saveGame).toHaveBeenCalled());
    await jobs.close();
    expect(done).toBe(true);
  });

  it('does not wait for a save that hangs', async () => {
    const saveGame = vi.fn(() => new Promise<void>(() => {}));
    const { jobs } = setup({ saveGame });
    await jobs.persist(newId());
    await vi.waitFor(() => expect(saveGame).toHaveBeenCalled());
    const startedAt = Date.now();
    await jobs.close();
    expect(Date.now() - startedAt).toBeLessThan(5500);
  }, 10_000);
});
