import mongoose from 'mongoose';
import { createBackend } from './backend.js';
import { ConfigError, loadConfig, type Config } from './config.js';
import { connectMongo, mongoReady } from './infra/mongo.js';
import { createLogger } from './logger.js';
import { createShutdown } from './shutdown.js';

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
if (config.rateLimitBypassToken) {
  logger.warn('RATE_LIMIT_BYPASS_TOKEN is set: whoever has it can join without a limit');
}
process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled rejection'));

const { server, closeSteps } = createBackend({ config, logger, mongoReady });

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

const shutdown = createShutdown({
  logger,
  hardTimeoutMs: 15_000,
  exit: (code) => process.exit(code),
  steps: [
    {
      name: 'stop-mongo-retry',
      run: () => {
        shuttingDown = true;
        clearTimeout(mongoRetry);
        return Promise.resolve();
      },
    },
    ...closeSteps,
    { name: 'mongo', run: () => mongoose.disconnect() },
  ],
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => void shutdown());
}

server.listen(config.port, () => logger.info({ port: config.port }, 'server listening'));
