import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { runGame } from './src/host.js';
import { formatSummary, MAX_PLAYERS, notes, problems, summarise } from './src/metrics.js';
import type { PlayerRecord } from './src/recording.js';
import { fileStamp, isLocal, RESULTS, settings } from './src/settings.js';

const JOINS_PER_SEC = 20;
const ARTILLERY = 'artillery@2.0.34';

const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: {
    players: { type: 'string', default: '500' },
    questions: { type: 'string', default: '10' },
  },
});
const whole = (name: 'players' | 'questions', max: number): number => {
  const n = Number(values[name]);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`--${name}: 1 to ${max}`);
  return n;
};

async function main(): Promise<boolean> {
  const players = whole('players', MAX_PLAYERS);
  const questions = whole('questions', 50);
  const { target, origin, bypass, account } = settings();
  const local = isLocal(target);

  mkdirSync(RESULTS, { recursive: true });
  const name = path.join(RESULTS, `${fileStamp()}-${local ? 'local' : 'prod'}-${players}`);
  const recordsFile = `${name}.records.ndjson`;
  const logFile = `${name}.artillery.log`;
  let loaderLagP99Ms = 0;

  function readRecords(): PlayerRecord[] {
    if (!existsSync(recordsFile)) return [];
    const lines = readFileSync(recordsFile, 'utf8').trim().split('\n');
    return lines.map((line) => {
      const { lagP99Ms, record } = JSON.parse(line) as { lagP99Ms: number; record: PlayerRecord };
      loaderLagP99Ms = Math.max(loaderLagP99Ms, lagP99Ms);
      return record;
    });
  }

  function startPlayers(code: string): Promise<PlayerRecord[]> {
    // Artillery bundles the processor to CommonJS in this folder, and this package is "module".
    const bundle = path.join(import.meta.dirname, 'src/dist');
    mkdirSync(bundle, { recursive: true });
    writeFileSync(path.join(bundle, 'package.json'), '{ "type": "commonjs" }\n');
    const log = openSync(logFile, 'w');
    const args = [`--package=${ARTILLERY}`, 'dlx', 'artillery', 'run', '--quiet'];
    // Its own process group, so that Ctrl+C leaves it to us: the game has to be ended first.
    const artillery = spawn(
      'pnpm',
      [...args, '--output', `${name}.artillery.json`, 'scenario.yml'],
      {
        cwd: import.meta.dirname,
        stdio: ['ignore', log, log],
        env: {
          ...process.env,
          ARTILLERY_DISABLE_TELEMETRY: 'true',
          LOADTEST_TARGET: target,
          LOADTEST_CODE: code,
          LOADTEST_BYPASS: bypass,
          LOADTEST_RECORDS: recordsFile,
          LOADTEST_PLAYERS: String(players),
          LOADTEST_JOIN_SEC: String(Math.ceil(players / JOINS_PER_SEC)),
        },
        detached: true,
      },
    );
    return new Promise((resolve, reject) => {
      artillery.on('error', reject);
      artillery.on('exit', (exitCode) => {
        if (exitCode === 0) resolve(readRecords());
        else {
          const said = readFileSync(logFile, 'utf8').trim().split('\n').slice(-15).join('\n');
          reject(new Error(`Artillery stopped with exit code ${exitCode}:\n${said}`));
        }
      });
    });
  }

  const abort = new AbortController();
  // Not `once`: pnpm and tsx pass Ctrl+C on, so it arrives twice, and the second one would end this
  // process before the game is over on the server.
  process.on('SIGINT', () => {
    if (abort.signal.aborted) return;
    console.log('\nending the game …');
    abort.abort();
  });

  const recording = await runGame({
    ...{ target, origin, bypass, account, players, questions, startPlayers },
    register: local,
    timeLimitSec: 10,
    revealPauseMs: 3000,
    signal: abort.signal,
    log: (line) => console.log(`${new Date().toLocaleTimeString('en-GB')}  ${line}`),
  });
  recording.loaderLagP99Ms = loaderLagP99Ms;
  rmSync(recordsFile, { force: true });
  const summary = summarise(recording);
  const found = problems(recording);
  const noted = notes(recording);
  writeFileSync(`${name}.recording.json`, JSON.stringify(recording));
  writeFileSync(
    `${name}.summary.json`,
    `${JSON.stringify({ ...summary, problems: found, notes: noted }, null, 2)}\n`,
  );

  console.log(`\n${formatSummary(summary)}\n`);
  console.log(`Files: ${path.relative(process.cwd(), name)}.{summary,recording,artillery}.json`);
  console.log(
    `Next:  pnpm run verify -- --game ${recording.gameId}${local ? '' : ' --ssh quizarena'}`,
  );
  for (const note of noted) console.log(`NOTE: ${note}.`);
  for (const problem of found) console.error(`PROBLEM: ${problem}`);
  if (found.length === 0) console.log('No problems.');
  return found.length === 0;
}

main().then(
  (clean) => process.exit(clean ? 0 : 1),
  (err: Error) => {
    console.error(`load test failed: ${err.message}`);
    process.exit(1);
  },
);
