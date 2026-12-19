import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';

const valid = {
  MONGODB_URI: 'mongodb://localhost:27017/quizarena',
  REDIS_URL: 'redis://localhost:6379',
  CORS_ORIGIN: 'http://localhost:5173',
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
});
