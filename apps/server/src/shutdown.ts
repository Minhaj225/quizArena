import type { Logger } from './logger.js';

export function createShutdown(deps: {
  logger: Logger;
  steps: Array<{ name: string; run: () => Promise<void> }>;
  hardTimeoutMs: number;
  exit: (code: number) => void;
}): () => Promise<void> {
  const { logger, steps, hardTimeoutMs, exit } = deps;
  let running: Promise<void> | undefined;

  async function run(): Promise<void> {
    let exited = false;
    const exitOnce = (code: number) => {
      if (exited) return;
      exited = true;
      exit(code);
    };
    const hardTimer = setTimeout(() => {
      logger.error({ hardTimeoutMs }, 'shutdown timed out, forcing exit');
      exitOnce(1);
    }, hardTimeoutMs);

    for (const { name, run: runStep } of steps) {
      logger.info({ step: name }, 'shutdown step');
      try {
        await runStep();
      } catch (err) {
        logger.error({ err, step: name }, 'shutdown step failed');
      }
    }
    clearTimeout(hardTimer);
    exitOnce(0);
  }

  return () => (running ??= run());
}
