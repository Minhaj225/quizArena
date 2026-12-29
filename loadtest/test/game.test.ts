import { spawn } from 'node:child_process';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { useTestDb } from '../../apps/server/test/helpers/testDb.js';
import { runGame, type RunOptions } from '../src/host.js';
import { problems, summarise } from '../src/metrics.js';
import { playPlayer } from '../src/player.js';
import { startCluster, TOKEN } from './cluster.js';

useTestDb(`loadtest-${process.pid}`);
type Cluster = Awaited<ReturnType<typeof startCluster>>;
const clusters: Cluster[] = [];
let killed = false;
afterAll(async () => {
  await Promise.all(clusters.map((cluster, i) => cluster.close(i === 1 && killed)));
});

/** Quick answers and pauses, so that a game takes seconds. */
async function options(
  { url, account }: Cluster,
  over: Partial<RunOptions> = {},
): Promise<RunOptions> {
  return {
    target: url,
    origin: 'http://localhost:5173',
    account: await account(),
    register: false,
    bypass: TOKEN,
    players: 8,
    questions: 2,
    timeLimitSec: 5,
    revealPauseMs: 200,
    log: () => {},
    startPlayers: (code) =>
      Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          playPlayer({
            ...{ target: url, code, bypass: TOKEN, nickname: `Player ${i}` },
            answerDelayMs: () => 200 + Math.random() * 2000,
          }),
        ),
      ),
    ...over,
  };
}

describe.concurrent('a load test game', () => {
  it('is played to the end by everyone, on both replicas', async () => {
    const cluster = await startCluster();
    clusters[0] = cluster;
    const lines: string[] = [];
    const run = await runGame(await options(cluster, { log: (line) => lines.push(line) }));

    expect(problems(run)).toEqual([]);
    expect(run.questions.map((q) => q.endsAt - q.startsAt)).toEqual([5000, 5000]);
    expect(run.latecomer.answers.map((a) => a.code)).toEqual(['WINDOW_CLOSED', 'WINDOW_CLOSED']);
    const { ackMs, fanOutMs, skewMs } = summarise(run);
    expect([ackMs.n, fanOutMs.n, skewMs.perQuestion.length]).toEqual([16, 16, 2]);
    expect(fanOutMs.max).toBeGreaterThanOrEqual(0);
    // The phones and the database agree.
    const saved = new Map(run.saved.map(({ id, score }) => [id, score]));
    expect(run.players.map((p) => saved.get(p.playerId ?? ''))).toEqual(
      run.players.map((p) => p.finalScore),
    );
    expect(lines).toContain('question 2 shown');
  }, 40_000);

  it('loses no answer and no score when a replica dies', async () => {
    const cluster = await startCluster();
    clusters[1] = cluster;
    const run = await runGame(
      await options(cluster, {
        log: (line) => {
          if (line !== 'question 1 shown') return;
          // Three seconds of countdown, and then in the middle of the answers.
          setTimeout(() => {
            killed = true;
            void cluster.killFirst();
          }, 4000);
        },
      }),
    );

    expect(problems(run)).toEqual([]);
    expect(run.players.reduce((n, p) => n + p.disconnects, 0)).toBeGreaterThan(0);
    const game = await cluster.store.finished(run.gameId);
    for (const player of run.players) {
      const stored = game?.players.find((p) => p.id === player.playerId);
      const accepted = player.answers.filter((a) => a.code === 'OK' || a.code === 'DUPLICATE');
      expect(stored?.answers.filter(Boolean)).toHaveLength(accepted.length);
      expect(stored?.score).toBe(player.finalScore);
    }
  }, 40_000);

  it('stops before the game when the server does not take the bypass token', async () => {
    const cluster = await startCluster();
    clusters[2] = cluster;
    const run = runGame(await options(cluster, { bypass: 'wrong', players: 100 }));
    await expect(run).rejects.toThrow(/BYPASS_TOKEN/);
  }, 20_000);

  it('blames a lost connection only for the question it interrupted', async () => {
    const cluster = await startCluster();
    clusters[4] = cluster;
    let asked = 0;
    const run = await runGame(
      await options(cluster, {
        players: 1,
        log: (line) => {
          if (line === 'question 1 shown') setTimeout(cluster.dropAll, 3500);
        },
        startPlayers: async (code) => [
          await playPlayer({
            ...{ target: cluster.url, code, bypass: TOKEN, nickname: 'Slow' },
            // In time for the first question, too late for the second.
            answerDelayMs: () => ((asked += 1) === 1 ? 2500 : 5500),
          }),
        ],
      }),
    );
    const [slow] = run.players;
    expect(slow?.disconnects).toBeGreaterThan(0);
    expect(slow?.answers).toMatchObject([
      { qIndex: 0, code: 'OK' },
      { qIndex: 1, code: 'NOT_SENT', interrupted: false },
    ]);
  }, 40_000);

  // Its own `expect`: the global one forgets its test when a concurrent one finishes first.
  it('ends the game on the server after Ctrl+C, also on a slow connection', async ({ expect }) => {
    const cluster = await startCluster({ delayMs: 60 });
    clusters[5] = cluster;
    const account = await cluster.account();
    // A process group of its own gets the signal as a whole, as from a terminal.
    const run = spawn('pnpm', ['run', 'game', '--players', '1'], {
      cwd: path.join(import.meta.dirname, '..'),
      detached: true,
      env: {
        ...process.env,
        TARGET: cluster.url,
        ORIGIN: 'http://localhost:5173',
        BYPASS_TOKEN: TOKEN,
        HOST_EMAIL: account.email,
        HOST_PASSWORD: account.password,
      },
    });
    let output = '';
    run.stdout.on('data', (data: Buffer) => {
      const before = output;
      output += data.toString();
      if (/code \d{6}/.test(output) && !/code \d{6}/.test(before)) {
        process.kill(-(run.pid as number), 'SIGINT');
      }
    });
    await new Promise((resolve) => run.on('close', resolve));
    const gameId = /game (\w{24})/.exec(output)?.[1] ?? '';
    await expect
      .poll(() => cluster.store.state(gameId), { timeout: 5000 })
      .toMatchObject({ phase: 'ENDED' });
  }, 40_000);

  it('ends the game on the server when it is interrupted', async () => {
    const cluster = await startCluster();
    clusters[3] = cluster;
    const abort = new AbortController();
    let gameId = '';
    const run = runGame(
      await options(cluster, {
        signal: abort.signal,
        log: (line) => {
          gameId = /game (\w{24})/.exec(line)?.[1] ?? gameId;
          if (line === 'question 1 shown') abort.abort();
        },
      }),
    );
    await expect(run).rejects.toThrow(/interrupted/i);
    expect(await cluster.store.state(gameId)).toMatchObject({ phase: 'ENDED' });
  }, 20_000);
});
