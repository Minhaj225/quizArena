import type { CreatedGame } from '@quizarena/shared';
import { describe, expect, it } from 'vitest';
import { newUser, randomIp, testApi } from './helpers/testApi.js';
import { useTestDb } from './helpers/testDb.js';

useTestDb('games');
const { agent, redis } = testApi();

async function host() {
  const client = agent();
  await client.post('/api/auth/register').send(newUser()).expect(201);
  return client;
}
type Client = Awaited<ReturnType<typeof host>>;

const question = {
  id: 'q1',
  type: 'tf',
  text: 'Is Paris a capital?',
  options: [
    { id: 't', text: 'True' },
    { id: 'f', text: 'False' },
  ],
  correctOptionIds: ['t'],
  timeLimitSec: 10,
  points: 1000,
};
async function quiz(client: Client, publish = true): Promise<string> {
  const created = await client.post('/api/quizzes').send({ title: 'Capitals' }).expect(201);
  const { id } = created.body as { id: string };
  await client
    .patch(`/api/quizzes/${id}`)
    .send({ questions: [question] })
    .expect(200);
  if (publish) await client.post(`/api/quizzes/${id}/publish`).expect(200);
  return id;
}

describe('POST /api/games', () => {
  it('opens a room that anybody can look up', async () => {
    const client = await host();
    const res = await client.post('/api/games').send({ quizId: await quiz(client) });
    expect(res.status).toBe(201);
    const { gameId, code } = res.body as CreatedGame;
    expect(gameId).toMatch(/^[a-f0-9]{24}$/);
    const room = await agent().get(`/api/rooms/${code}`).expect(200);
    expect(room.body).toEqual({ exists: true, locked: false, phase: 'LOBBY' });
  });

  it('keeps the quiz as it was at the start', async () => {
    const client = await host();
    const quizId = await quiz(client);
    const res = await client.post('/api/games').send({ quizId }).expect(201);
    await client.delete(`/api/quizzes/${quizId}`).expect(204);
    const stored = await redis.get(`g:{${(res.body as CreatedGame).gameId}}:quiz`);
    expect(JSON.parse(stored ?? '')).toEqual({ title: 'Capitals', questions: [question] });
  });

  it('limits how many games one host creates', async () => {
    const client = await host();
    const quizId = await quiz(client);
    for (let i = 0; i < 30; i += 1) await client.post('/api/games').send({ quizId }).expect(201);
    const refused = await client.post('/api/games').send({ quizId }).expect(429);
    expect(refused.body).toMatchObject({ code: 'RATE_LIMITED' });
    const other = await host();
    await other
      .post('/api/games')
      .send({ quizId: await quiz(other) })
      .expect(201);
  });

  it('refuses drafts, strangers and nonsense', async () => {
    const client = await host();
    const draft = await client.post('/api/games').send({ quizId: await quiz(client, false) });
    expect(draft.status).toBe(422);
    expect(draft.body).toMatchObject({ code: 'QUIZ_INCOMPLETE' });
    const own = await quiz(client);
    await (await host()).post('/api/games').send({ quizId: own }).expect(404);
    await client.post('/api/games').send({ quizId: 'nope' }).expect(404);
    await client.post('/api/games').send({}).expect(400);
    await agent().post('/api/games').send({ quizId: own }).expect(401);
  });
});

describe('GET /api/rooms/:code', () => {
  const missing = { exists: false, locked: false, phase: null };

  it.each(['999999x', 'abc', '12345'])('knows no room %s', async (code) => {
    const res = await agent().get(`/api/rooms/${code}`).expect(200);
    expect(res.body).toEqual(missing);
  });

  it('does not offer a game that has ended', async () => {
    const client = await host();
    const res = await client.post('/api/games').send({ quizId: await quiz(client) });
    const { gameId, code } = res.body as CreatedGame;
    await redis.hset(`g:{${gameId}}:state`, 'phase', 'ENDED');
    expect((await agent().get(`/api/rooms/${code}`)).body).toEqual(missing);
  });

  it('allows 60 lookups a minute per IP', async () => {
    const client = agent(randomIp());
    const lookups = Array.from({ length: 61 }, () => client.get('/api/rooms/12345'));
    const statuses = (await Promise.all(lookups)).map((res) => res.status);
    expect(statuses.filter((status) => status === 429)).toHaveLength(1);
  });
});
