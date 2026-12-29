import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { check, type Dump } from './src/check.js';
import type { Recording } from './src/recording.js';
import { onServer } from './src/server.js';
import { RESULTS } from './src/settings.js';

const SHOWN = 20;

function readRecording(gameId: string): Recording {
  const files = existsSync(RESULTS) ? readdirSync(RESULTS) : [];
  for (const file of files.filter((name) => name.endsWith('.recording.json'))) {
    const run = JSON.parse(readFileSync(path.join(RESULTS, file), 'utf8')) as Recording;
    if (run.gameId === gameId) return run;
  }
  throw new Error(`No recording of game ${gameId} in ${RESULTS}`);
}

function readRedis(gameId: string, ssh?: string): Dump {
  const [program, args] = onServer(
    `docker compose exec -T server-1 node --input-type=module - ${gameId}`,
    ssh,
  );
  const { status, stdout, stderr, error } = spawnSync(program, args, {
    input: readFileSync(path.join(import.meta.dirname, 'dump.mjs')),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (error) throw error;
  if (status !== 0) throw new Error(`Reading Redis failed:\n${stderr.trim()}`);
  return JSON.parse(stdout) as Dump;
}

try {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== '--'),
    options: { game: { type: 'string' }, ssh: { type: 'string' } },
  });
  const gameId = values.game ?? '';
  // It becomes part of a shell command.
  if (!/^[a-f0-9]{24}$/.test(gameId)) throw new Error('--game takes the game id of a run');
  const run = readRecording(gameId);
  const stored = readRedis(gameId, values.ssh);
  const found = check(run, stored);
  const joined = run.players.filter(({ playerId }) => playerId !== null).length;
  console.log(
    `Game ${gameId}: ${run.questions.length} questions, ${joined} players and the latecomer, ${stored.answers.length} stored answers`,
  );
  for (const problem of found.slice(0, SHOWN)) console.error(`PROBLEM: ${problem}`);
  if (found.length > SHOWN) console.error(`… and ${found.length - SHOWN} more`);
  if (found.length === 0) {
    console.log(
      'PASSED: the game ended, no answer was stored after its question, no accepted answer is missing, and every score equals the sum of the stored answers on the phone, in Redis and in MongoDB.',
    );
  }
  process.exitCode = found.length === 0 ? 0 : 1;
} catch (err) {
  console.error(`verify: ${(err as Error).message}`);
  process.exitCode = 1;
}
