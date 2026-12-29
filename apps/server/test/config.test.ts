import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';

const valid = {
  MONGODB_URI: 'mongodb://localhost:27017/quizarena',
  REDIS_URL: 'redis://localhost:6379',
  CORS_ORIGIN: 'http://localhost:5173',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
};

describe('loadConfig', () => {
  it('returns a typed config with defaults', () => {
    const config = loadConfig(valid);
    expect(config).toMatchObject({
      nodeEnv: 'development',
      port: 3000,
      gitSha: 'dev',
      mongodbUri: valid.MONGODB_URI,
      redisUrl: valid.REDIS_URL,
      redisPassword: undefined,
      corsOrigins: ['http://localhost:5173'],
      trustProxy: 0,
      logLevel: 'info',
      metricsToken: 'dev',
      accessTokenTtlSec: 900,
      refreshTokenTtlSec: 604_800,
      cookieSecure: false,
      cookieSameSite: 'lax',
    });
    expect(config.instanceId).not.toBe('');
  });

  it('treats empty values as unset, as in a filled-in .env template', () => {
    const config = loadConfig({ ...valid, REDIS_PASSWORD: '', METRICS_TOKEN: '', PORT: '' });
    expect(config).toMatchObject({ redisPassword: undefined, metricsToken: 'dev', port: 3000 });
  });

  it('names every missing variable', () => {
    const load = () => loadConfig({ CORS_ORIGIN: valid.CORS_ORIGIN });
    expect(load).toThrow(ConfigError);
    expect(load).toThrow(/MONGODB_URI/);
    expect(load).toThrow(/REDIS_URL/);
  });

  it('requires METRICS_TOKEN in production', () => {
    expect(() => loadConfig({ ...valid, NODE_ENV: 'production' })).toThrow(/METRICS_TOKEN/);
  });

  it('rejects a non-numeric PORT', () => {
    expect(() => loadConfig({ ...valid, PORT: 'abc' })).toThrow(/PORT/);
  });

  it('rejects a CORS_ORIGIN that contains no origin', () => {
    expect(() => loadConfig({ ...valid, CORS_ORIGIN: ' , ' })).toThrow(/CORS_ORIGIN/);
  });

  it.each([undefined, 'x'.repeat(31)])('rejects JWT_ACCESS_SECRET %j', (secret) => {
    expect(() => loadConfig({ ...valid, JWT_ACCESS_SECRET: secret })).toThrow(/JWT_ACCESS_SECRET/);
  });

  it('reads token lifetimes as seconds', () => {
    const config = loadConfig({ ...valid, ACCESS_TOKEN_TTL: '30s', REFRESH_TOKEN_TTL: '12h' });
    expect(config).toMatchObject({ accessTokenTtlSec: 30, refreshTokenTtlSec: 43_200 });
  });

  it.each(['15 minutes', '15', '0m'])('rejects the token lifetime %j', (ttl) => {
    expect(() => loadConfig({ ...valid, ACCESS_TOKEN_TTL: ttl })).toThrow(/ACCESS_TOKEN_TTL/);
  });

  it('accepts SameSite=None only together with Secure, as browsers do', () => {
    const none = { ...valid, COOKIE_SAMESITE: 'none' };
    expect(() => loadConfig(none)).toThrow(/COOKIE_SECURE/);
    expect(loadConfig({ ...none, COOKIE_SECURE: 'true' })).toMatchObject({
      cookieSecure: true,
      cookieSameSite: 'none',
    });
  });

  it('needs a sender once emails are switched on', () => {
    expect(loadConfig(valid)).toMatchObject({ resendApiKey: undefined, emailFrom: undefined });
    const withKey = { ...valid, RESEND_API_KEY: 're_1' };
    expect(() => loadConfig(withKey)).toThrow(/EMAIL_FROM/);
    expect(loadConfig({ ...withKey, EMAIL_FROM: 'QuizArena <r@example.com>' })).toMatchObject({
      resendApiKey: 're_1',
      emailFrom: 'QuizArena <r@example.com>',
    });
  });

  it('has no rate-limit bypass unless a long enough token is set', () => {
    const load = (token: string) => loadConfig({ ...valid, RATE_LIMIT_BYPASS_TOKEN: token });
    expect(load('')).toMatchObject({ rateLimitBypassToken: undefined });
    expect(() => load('x'.repeat(15))).toThrow(/RATE_LIMIT_BYPASS_TOKEN/);
    expect(load('x'.repeat(16))).toMatchObject({ rateLimitBypassToken: 'x'.repeat(16) });
  });

  it('links to APP_URL, or to the first allowed origin', () => {
    expect(loadConfig({ ...valid, APP_URL: 'https://a.test/' }).appUrl).toBe('https://a.test');
    const two = { ...valid, CORS_ORIGIN: 'https://b.test/,https://c.test', APP_URL: '' };
    expect(loadConfig(two).appUrl).toBe('https://b.test');
  });
});
