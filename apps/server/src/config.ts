import os from 'node:os';
import { z } from 'zod';
import { parseOrigins } from './http/cors.js';

export type Config = {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  instanceId: string;
  gitSha: string;
  mongodbUri: string;
  redisUrl: string;
  redisPassword: string | undefined;
  corsOrigins: string[];
  trustProxy: number;
  logLevel: string;
  metricsToken: string;
};

export class ConfigError extends Error {}

const required = z.string({ error: 'is required' });

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(0).max(65535).default(3000),
    INSTANCE_ID: z.string().optional(),
    GIT_SHA: z.string().default('dev'),
    MONGODB_URI: required,
    REDIS_URL: required,
    REDIS_PASSWORD: z.string().optional(),
    CORS_ORIGIN: required.refine((raw) => parseOrigins(raw).length > 0, 'contains no origin'),
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    METRICS_TOKEN: z.string().optional(),
  })
  .refine((env) => env.NODE_ENV !== 'production' || env.METRICS_TOKEN, {
    path: ['METRICS_TOKEN'],
    message: 'is required in production',
    // Report it together with other problems instead of only after they are fixed.
    when: () => true,
  });

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  // A filled-in .env template has `NAME=` lines; treat those as unset.
  const set = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const result = EnvSchema.safeParse(set);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new ConfigError(`Invalid environment: ${problems.join('; ')}`);
  }
  const e = result.data;
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    instanceId: e.INSTANCE_ID ?? os.hostname(),
    gitSha: e.GIT_SHA,
    mongodbUri: e.MONGODB_URI,
    redisUrl: e.REDIS_URL,
    redisPassword: e.REDIS_PASSWORD,
    corsOrigins: parseOrigins(e.CORS_ORIGIN),
    trustProxy: e.TRUST_PROXY,
    logLevel: e.LOG_LEVEL,
    metricsToken: e.METRICS_TOKEN ?? 'dev',
  };
}
