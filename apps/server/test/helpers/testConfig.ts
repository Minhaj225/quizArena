import { loadConfig, type Config } from '../../src/config.js';

export const TEST_ORIGIN = 'https://app.test';

export function testConfig(env: NodeJS.ProcessEnv = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    INSTANCE_ID: 'test-1',
    MONGODB_URI: 'mongodb://unused',
    REDIS_URL: 'redis://unused',
    CORS_ORIGIN: TEST_ORIGIN,
    JWT_ACCESS_SECRET: 'test-secret-'.repeat(4),
    TRUST_PROXY: '1',
    ...env,
  });
}
