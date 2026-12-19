import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShutdown } from '../src/shutdown.js';

const logger = pino({ level: 'silent' });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const step = (name: string, calls: string[], run?: () => Promise<void>) => ({
  name,
  run: () => {
    calls.push(name);
    return run ? run() : Promise.resolve();
  },
});

describe('createShutdown', () => {
  it('runs the steps in order, then exits 0', async () => {
    const calls: string[] = [];
    const exit = vi.fn((code: number) => void calls.push(`exit ${code}`));
    const shutdown = createShutdown({
      logger,
      steps: [step('a', calls), step('b', calls)],
      hardTimeoutMs: 15_000,
      exit,
    });
    await shutdown();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toEqual(['a', 'b', 'exit 0']);
  });

  it('logs a failing step and still runs the rest', async () => {
    const calls: string[] = [];
    const error = vi.spyOn(logger, 'error');
    const exit = vi.fn();
    const shutdown = createShutdown({
      logger,
      steps: [step('a', calls, () => Promise.reject(new Error('boom'))), step('b', calls)],
      hardTimeoutMs: 15_000,
      exit,
    });
    await shutdown();
    expect(calls).toEqual(['a', 'b']);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ step: 'a' }), expect.any(String));
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('exits 1 once when a step hangs past the hard timeout', async () => {
    const exit = vi.fn();
    const shutdown = createShutdown({
      logger,
      steps: [{ name: 'hangs', run: () => new Promise<void>(() => {}) }],
      hardTimeoutMs: 15_000,
      exit,
    });
    void shutdown();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(exit.mock.calls).toEqual([[1]]);
  });

  it('runs each step once when called twice', async () => {
    const calls: string[] = [];
    const exit = vi.fn();
    const shutdown = createShutdown({
      logger,
      steps: [step('a', calls)],
      hardTimeoutMs: 15_000,
      exit,
    });
    await Promise.all([shutdown(), shutdown()]);
    expect(calls).toEqual(['a']);
    expect(exit).toHaveBeenCalledTimes(1);
  });
});
