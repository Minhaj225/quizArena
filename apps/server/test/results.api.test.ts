import type { GameResultsResponse, GameSummaryDto } from '@quizarena/shared';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Types } from 'mongoose';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FinishedGame } from '../src/game/gameStore.js';
import { GameSessionModel } from '../src/models/gameSession.js';
import { PlayerResultModel } from '../src/models/playerResult.js';
import { createSaveGame } from '../src/results/saveGame.js';
import { finishedGame, hugeGame, putGame } from './helpers/finishedGame.js';
import { parseCsv } from './helpers/parseCsv.js';
import { newUser, testApi } from './helpers/testApi.js';
import { useTestDb } from './helpers/testDb.js';

useTestDb('resultsApi');
const reports = { enabled: false, send: vi.fn<(gameId: string) => Promise<void>>() };
const { agent, app, redis, store, group } = testApi({ reports });
const logger = pino({ level: 'silent' });
const saveGame = createSaveGame({ store, logger, onSaved: () => Promise.resolve() });
afterEach(() => {
  vi.restoreAllMocks();
  reports.enabled = false;
  reports.send.mockReset().mockResolvedValue(undefined);
});

async function host() {
  const client = agent();
  const res = await client.post('/api/auth/register').send(newUser()).expect(201);
  return { client, hostId: (res.body as { id: string }).id };
}
async function saved(hostId: string, game: FinishedGame = finishedGame()): Promise<string> {
  game.state.hostId = hostId;
  const gameId = await putGame(redis, group, game);
  await saveGame(gameId);
  return gameId;
}
const savedBody = (body: unknown) => {
  const response = body as GameResultsResponse;
  if (response.state !== 'saved') throw new Error(response.state);
  return response.results;
};

describe('GET /api/games', () => {
  it('lists the own games, newest first', async () => {
    const [ana, bob] = [await host(), await host()];
    const older = await saved(ana.hostId);
    const newer = await saved(
      ana.hostId,
      finishedGame({ endedAt: Date.UTC(2026, 11, 28), qIndex: 1 }),
    );
    await saved(bob.hostId);
    const games = (await ana.client.get('/api/games').expect(200)).body as GameSummaryDto[];
    expect(games.map((g) => g.id)).toEqual([newer, older]);
    expect(games[1]).toEqual({
      id: older,
      title: 'Capitals',
      status: 'ended',
      startedAt: '2026-12-27T14:00:00.000Z',
      endedAt: '2026-12-27T14:05:00.000Z',
      playerCount: 4,
      questionCount: 3,
    });
    expect(games[0]).toMatchObject({ status: 'aborted', questionCount: 2 });
  });

  it('stops at 100', async () => {
    const { client, hostId } = await host();
    const template = await GameSessionModel.findById(await saved(hostId)).lean();
    const copies = Array.from({ length: 104 }, () => ({ ...template, _id: new Types.ObjectId() }));
    await GameSessionModel.insertMany(copies);
    expect((await client.get('/api/games').expect(200)).body).toHaveLength(100);
  });
});

describe('GET /api/games/:id', () => {
  it('has the results of a saved game', async () => {
    const { client, hostId } = await host();
    const id = await saved(hostId);
    const results = savedBody((await client.get(`/api/games/${id}`).expect(200)).body);
    expect(results).toMatchObject({
      ...{ id, title: 'Capitals', code: '123456', status: 'ended', playerCount: 4 },
      ...{ questionCount: 3, totalQuestions: 3, hardestQIndex: 0, emailEnabled: false },
      // 5 right answers out of 3 + 4 + 4 chances; 9 answers in 41 seconds.
      accuracy: 5 / 11,
    });
    expect(results.avgResponseMs).toBeCloseTo(41_000 / 9, -1);
    expect(results.players.map((p) => [p.rank, p.nickname, p.score, p.correctCount])).toEqual([
      [1, 'Ana', 2020, 2],
      [2, 'Cem', 900, 1],
      [3, 'Dan', 800, 1],
      [4, 'Bob', 750, 1],
    ]);
    expect(results.questions[0]).toMatchObject({
      ...{ qIndex: 0, eligible: 3, answered: 2, correct: 1, accuracy: 1 / 3 },
      distribution: { a: 1, b: 1, c: 0 },
      question: { text: 'Capital of France?', correctOptionIds: ['b'] },
    });
  });

  it('has no NaN for a game without answers or players', async () => {
    const { client, hostId } = await host();
    const id = await saved(hostId, { ...finishedGame(), players: [] });
    const results = savedBody((await client.get(`/api/games/${id}`).expect(200)).body);
    expect(results).toMatchObject({ accuracy: null, avgResponseMs: null, hardestQIndex: null });
  });

  it('says so while the game is running, or not saved yet, without asking MongoDB', async () => {
    const { client, hostId } = await host();
    const find = vi.spyOn(GameSessionModel, 'findOne').mockRejectedValue(new Error('down'));
    const running = await putGame(redis, group, finishedGame({ hostId, phase: 'QUESTION' }));
    const ended = await putGame(redis, group, finishedGame({ hostId }));
    expect((await client.get(`/api/games/${running}`).expect(200)).body).toEqual({ state: 'live' });
    expect((await client.get(`/api/games/${ended}`).expect(200)).body).toEqual({ state: 'saving' });
    expect(find).not.toHaveBeenCalled();
  });

  it('gets a game saved that ended under the version before, which kept no list', async () => {
    const { client, hostId } = await host();
    const id = await putGame(redis, group, finishedGame({ hostId, endedAt: 0 }));
    await redis.srem(`${group}:games:active`, id);
    const running = await putGame(redis, group, finishedGame({ hostId, phase: 'QUESTION' }));
    await redis.srem(`${group}:games:active`, running);
    expect((await client.get(`/api/games/${id}`).expect(200)).body).toEqual({ state: 'saving' });
    await client.get(`/api/games/${running}`).expect(200);
    const { unsaved, running: listed } = await store.activeGames();
    expect(unsaved).toContain(id);
    expect(listed).not.toContain(running);
  });
});

describe('access', () => {
  it("hides other hosts' games in every state, and unknown ones", async () => {
    const [ana, bob] = [await host(), await host()];
    const { hostId } = ana;
    const ids = [
      await saved(hostId),
      await putGame(redis, group, finishedGame({ hostId, phase: 'QUESTION' })),
      await putGame(redis, group, finishedGame({ hostId })),
      'f'.repeat(24),
      'nonsense',
    ];
    for (const id of ids) {
      const { client } = bob;
      for (const [path, request] of [
        [`/api/games/${id}`, client.get(`/api/games/${id}`)],
        [`${id}.csv`, client.get(`/api/games/${id}/results.csv`)],
        [`${id} report`, client.post(`/api/games/${id}/email-report`)],
      ] as const) {
        const res = await request;
        expect([path, res.status, (res.body as { code: string }).code]).toEqual([
          path,
          404,
          'NOT_FOUND',
        ]);
      }
    }
  });

  it('needs a login', async () => {
    for (const path of ['', `/${'f'.repeat(24)}`, `/${'f'.repeat(24)}/results.csv`]) {
      await agent().get(`/api/games${path}`).expect(401);
    }
  });
});

describe('GET /api/games/:id/results.csv', () => {
  it('has the same numbers as the results page', async () => {
    const { client, hostId } = await host();
    const id = await saved(hostId);
    const res = await client.get(`/api/games/${id}/results.csv`).expect(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="quizarena-123456-2026-12-27.csv"',
    );
    const [header, ...rows] = parseCsv(res.text.replace(/^\uFEFF/, ''));
    const { players } = savedBody((await client.get(`/api/games/${id}`)).body);
    expect(header?.slice(0, 4)).toEqual(['Rank', 'Nickname', 'Score', 'Correct answers']);
    expect(rows.map((row) => row.slice(0, 4))).toEqual(
      players.map((p) => [p.rank, p.nickname, p.score, p.correctCount].map(String)),
    );
  });

  it('breaks off when the database fails halfway, instead of looking complete', async () => {
    const { client, hostId } = await host();
    const id = await saved(hostId);
    const cookie = (await client.post('/api/auth/refresh').expect(204)).headers['set-cookie'];
    const real = await PlayerResultModel.find({ gameId: id }).lean();
    const failing = async function* () {
      await Promise.resolve();
      yield real[0];
      throw new Error('connection lost');
    };
    vi.spyOn(PlayerResultModel, 'find').mockReturnValue({
      sort: () => ({ lean: () => ({ cursor: failing }) }),
    } as never);
    const server = http.createServer(app).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const headers = { cookie: (cookie as unknown as string[]).join('; ') };
    const res = await fetch(`http://127.0.0.1:${port}/api/games/${id}/results.csv`, { headers });
    expect(res.status).toBe(200);
    await expect(res.text()).rejects.toThrow();
    server.close();
  });

  it('sends the largest game in pieces', async () => {
    const { client, hostId } = await host();
    const id = await saved(hostId, hugeGame());
    let pieces = 0;
    const res = await client
      .get(`/api/games/${id}/results.csv`)
      .buffer(true)
      .parse((stream, done) => {
        let text = '';
        stream.on('data', (piece: Buffer) => {
          pieces += 1;
          text += piece.toString();
        });
        stream.on('end', () => done(null, text));
      });
    expect(parseCsv(res.body as string)).toHaveLength(601);
    expect(pieces).toBeGreaterThan(10);
    await redis.del(await redis.keys(`g:{${id}}:*`));
  }, 30_000);
});

describe('POST /api/games/:id/email-report', () => {
  it('orders the report of a saved game', async () => {
    reports.enabled = true;
    const { client, hostId } = await host();
    const id = await saved(hostId);
    expect(savedBody((await client.get(`/api/games/${id}`)).body).emailEnabled).toBe(true);
    await client.post(`/api/games/${id}/email-report`).expect(202, {});
    expect(reports.send).toHaveBeenCalledExactlyOnceWith(id);
  });

  it('says so when this server sends no emails', async () => {
    const { client, hostId } = await host();
    const res = await client.post(`/api/games/${await saved(hostId)}/email-report`).expect(409);
    expect(res.body).toMatchObject({
      code: 'CONFLICT',
      message: 'Email reports are not set up on this server',
    });
    expect(reports.send).not.toHaveBeenCalled();
  });

  it('allows five an hour', async () => {
    reports.enabled = true;
    const { client, hostId } = await host();
    const path = `/api/games/${await saved(hostId)}/email-report`;
    for (let i = 0; i < 5; i += 1) await client.post(path).expect(202);
    await client.post(path).expect(429);
    expect(reports.send).toHaveBeenCalledTimes(5);
  });

  it('needs a login', async () => {
    await agent()
      .post(`/api/games/${'f'.repeat(24)}/email-report`)
      .expect(401);
  });
});
