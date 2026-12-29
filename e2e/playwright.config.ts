import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

// Own ports and databases let several runs share one computer. build.sh reads the same ports.
const apiPort = Number(process.env.E2E_API_PORT ?? 3100);
const webPort = Number(process.env.E2E_WEB_PORT ?? 4173);
const apiUrl = `http://localhost:${apiPort}`;
const webUrl = `http://localhost:${webPort}`;

export default defineConfig({
  testDir: 'tests',
  outputDir: `test-results/${webPort}`,
  // A test that passes on the second try is a bug that nobody looks at.
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 240_000,
  expect: { timeout: 20_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: `playwright-report/${webPort}` }]],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: webUrl,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      name: 'server',
      command: 'node dist/index.js',
      cwd: '../apps/server',
      url: `${apiUrl}/ready`,
      env: {
        NODE_ENV: 'production',
        PORT: String(apiPort),
        REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
        MONGODB_URI: process.env.MONGODB_URI ?? 'mongodb://localhost:27017/quizarena-e2e',
        CORS_ORIGIN: webUrl,
        APP_URL: webUrl,
        JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
        METRICS_TOKEN: randomBytes(16).toString('hex'),
        COOKIE_SECURE: 'false',
        RESEND_API_KEY: '',
        LOG_LEVEL: 'warn',
      },
      stdout: 'pipe',
      reuseExistingServer: false,
    },
    {
      name: 'web',
      command: `node serve.mjs dist/${webPort} ${webPort}`,
      url: webUrl,
      reuseExistingServer: false,
    },
  ],
});
