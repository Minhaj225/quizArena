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
  jwtAccessSecret: string;
  accessTokenTtlSec: number;
  refreshTokenTtlSec: number;
  cookieSecure: boolean;
  cookieSameSite: 'lax' | 'none';
  /** The web app, for links in emails. */
  appUrl: string;
  /** Without it, emails are logged instead of sent. */
  resendApiKey: string | undefined;
  emailFrom: string | undefined;
  /** Clients that send it may join without the limit per IP. Only set during a load test. */
  rateLimitBypassToken: string | undefined;
};

export class ConfigError extends Error {}

const required = z.string({ error: 'is required' });

const SECONDS = { s: 1, m: 60, h: 3600, d: 86_400 };

/** "15m" → 900 */
const duration = z
  .string()
  .regex(/^[1-9]\d*[smhd]$/, 'must look like 30s, 15m, 12h or 7d')
  .transform((raw) => parseInt(raw, 10) * SECONDS[raw.slice(-1) as keyof typeof SECONDS]);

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
    JWT_ACCESS_SECRET: required.min(32, 'must have at least 32 characters'),
    ACCESS_TOKEN_TTL: duration.prefault('15m'),
    REFRESH_TOKEN_TTL: duration.prefault('7d'),
    COOKIE_SECURE: z.enum(['true', 'false']).default('false'),
    COOKIE_SAMESITE: z.enum(['lax', 'none']).default('lax'),
    APP_URL: z.string().optional(),
    RESEND_API_KEY: z.string().optional(),
    EMAIL_FROM: z.string().optional(),
    RATE_LIMIT_BYPASS_TOKEN: z.string().min(16, 'must have at least 16 characters').optional(),
  })
  .refine((env) => env.NODE_ENV !== 'production' || env.METRICS_TOKEN, {
    path: ['METRICS_TOKEN'],
    message: 'is required in production',
    // Report it together with other problems instead of only after they are fixed.
    when: () => true,
  })
  .refine((env) => !env.RESEND_API_KEY || env.EMAIL_FROM, {
    path: ['EMAIL_FROM'],
    message: 'is required when RESEND_API_KEY is set',
    when: () => true,
  })
  .refine((env) => env.COOKIE_SAMESITE !== 'none' || env.COOKIE_SECURE === 'true', {
    path: ['COOKIE_SECURE'],
    message: 'must be true when COOKIE_SAMESITE is none, or browsers drop the cookies',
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
  const corsOrigins = parseOrigins(e.CORS_ORIGIN);
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    instanceId: e.INSTANCE_ID ?? os.hostname(),
    gitSha: e.GIT_SHA,
    mongodbUri: e.MONGODB_URI,
    redisUrl: e.REDIS_URL,
    redisPassword: e.REDIS_PASSWORD,
    corsOrigins,
    trustProxy: e.TRUST_PROXY,
    logLevel: e.LOG_LEVEL,
    metricsToken: e.METRICS_TOKEN ?? 'dev',
    jwtAccessSecret: e.JWT_ACCESS_SECRET,
    accessTokenTtlSec: e.ACCESS_TOKEN_TTL,
    refreshTokenTtlSec: e.REFRESH_TOKEN_TTL,
    cookieSecure: e.COOKIE_SECURE === 'true',
    cookieSameSite: e.COOKIE_SAMESITE,
    appUrl: (e.APP_URL ?? corsOrigins[0] ?? '').replace(/\/+$/, ''),
    resendApiKey: e.RESEND_API_KEY,
    emailFrom: e.EMAIL_FROM,
    rateLimitBypassToken: e.RATE_LIMIT_BYPASS_TOKEN,
  };
}
