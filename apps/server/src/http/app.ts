import { createHash, timingSafeEqual } from 'node:crypto';
import { ErrorCode, type HealthResponse, type ReadyResponse } from '@quizarena/shared';
import cors from 'cors';
import express, { type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Config } from '../config.js';
import type { Logger } from '../logger.js';
import type { Metrics } from '../metrics.js';
import { corsOptions } from './cors.js';
import { HttpError, toHttpError } from './errors.js';

export type ReadinessProbe = { redis: () => Promise<boolean>; mongo: () => Promise<boolean> };

const PROBE_TIMEOUT_MS = 2000;

const REDACTED = ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'];

const sha256 = (text: string) => createHash('sha256').update(text).digest();
/** Takes the same time wherever the difference is. Hashed, because the lengths must be equal. */
const sameSecret = (a: string, b: string) => timingSafeEqual(sha256(a), sha256(b));

/** A probe that throws, or never answers, counts as down. */
async function check(probe: () => Promise<boolean>): Promise<'ok' | 'down'> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(resolve, PROBE_TIMEOUT_MS, false);
  });
  try {
    return (await Promise.race([probe(), timeout])) ? 'ok' : 'down';
  } catch {
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}

export function createApp(deps: {
  config: Config;
  logger: Logger;
  readiness: ReadinessProbe;
  api?: express.Router;
  metrics?: Pick<Metrics, 'read'>;
}): express.Express {
  const { config, logger, readiness, api, metrics } = deps;
  const app = express();
  app.set('trust proxy', config.trustProxy);

  app.use((_req, res, next) => {
    res.setHeader('X-Instance', config.instanceId);
    next();
  });
  // Log lines carry `instance` through the logger's base fields.
  app.use(
    pinoHttp({
      logger: logger.child({}, { redact: REDACTED }),
      // Caddy and Docker poll /health every few seconds; that would crowd out the rotated logs.
      autoLogging: { ignore: (req) => req.url === '/health' },
    }),
  );
  app.use(helmet());
  app.use(cors(corsOptions(config.corsOrigins)));

  app.get('/health', (_req, res) => {
    const body: HealthResponse = {
      status: 'ok',
      instance: config.instanceId,
      version: config.gitSha,
    };
    res.json(body);
  });

  app.get('/ready', async (_req, res) => {
    const [redis, mongo] = await Promise.all([check(readiness.redis), check(readiness.mongo)]);
    const ready = redis === 'ok' && mongo === 'ok';
    const body: ReadyResponse = {
      status: ready ? 'ready' : 'not_ready',
      redis,
      mongo,
      instance: config.instanceId,
    };
    res.status(ready ? 200 : 503).json(body);
  });

  if (metrics) {
    app.get('/metrics', async (req, res) => {
      if (!sameSecret(req.get('Authorization') ?? '', `Bearer ${config.metricsToken}`)) {
        throw new HttpError(401, ErrorCode.UNAUTHORIZED, 'Wrong or missing token');
      }
      res.json(await metrics.read());
    });
  }

  if (api) app.use('/api', api);

  app.use((_req, res) => {
    res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Route not found' });
  });

  const onError: ErrorRequestHandler = (err, req, res, next) => {
    const known = toHttpError(err);
    if (known && !res.headersSent) {
      const { status, code, message, extra } = known;
      res.status(status).json({ ok: false, code, message, ...extra });
      return;
    }
    req.log.error({ err }, 'unhandled request error');
    if (res.headersSent) return next(err);
    res.status(500).json({ ok: false, code: 'INTERNAL', message: 'Internal server error' });
  };
  app.use(onError);

  return app;
}
