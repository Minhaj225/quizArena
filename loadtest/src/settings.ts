import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';

const ROOT = path.join(import.meta.dirname, '..');
export const RESULTS = path.join(ROOT, 'results');
/** The start of every file name in results/. */
export const fileStamp = (): string => new Date().toISOString().slice(0, 19).replaceAll(':', '');
/** Written by local.sh. */
const LOCAL_ENV = path.join(ROOT, '.env.local');
export const LOCAL = 'http://127.0.0.1:8080';

export const isLocal = (target: string): boolean =>
  ['localhost', '127.0.0.1'].includes(new URL(target).hostname);

/** From the environment. For the local stack everything has a default. */
export function settings(env: NodeJS.ProcessEnv = process.env) {
  const target = (env.TARGET || LOCAL).replace(/\/+$/, '');
  const local = isLocal(target);
  const file = local && existsSync(LOCAL_ENV) ? parseEnv(readFileSync(LOCAL_ENV, 'utf8')) : {};
  const defaults: NodeJS.Dict<string> = local
    ? {
        ORIGIN: 'http://localhost:5173',
        BYPASS_TOKEN: file.RATE_LIMIT_BYPASS_TOKEN,
        HOST_EMAIL: 'loadtest@example.com',
        HOST_PASSWORD: 'local load test',
      }
    : {};
  const missing: string[] = [];
  const read = (name: string): string => {
    const value = env[name] || defaults[name];
    if (!value) missing.push(name);
    return value ?? '';
  };
  const found = {
    ...{ target, origin: read('ORIGIN').replace(/\/+$/, ''), bypass: read('BYPASS_TOKEN') },
    account: { email: read('HOST_EMAIL'), password: read('HOST_PASSWORD') },
  };
  if (missing.length > 0) {
    const hint = local ? 'Is the local stack up? ./local.sh up' : 'See loadtest/README.md';
    throw new Error(`Set ${missing.join(', ')}. ${hint}`);
  }
  return found;
}
