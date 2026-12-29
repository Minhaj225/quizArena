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
