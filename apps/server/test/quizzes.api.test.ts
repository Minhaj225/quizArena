import {
  publishProblems,
  QUIZ_LIMITS,
  type Question,
  type QuizDto,
  type QuizSummaryDto,
} from '@quizarena/shared';
import { describe, expect, it } from 'vitest';
import { QuizModel } from '../src/models/quiz.js';
import { newUser, testApi } from './helpers/testApi.js';
import { useTestDb } from './helpers/testDb.js';

useTestDb('quizzes');
const { agent } = testApi();

const single: Question = {
  id: 'q1',
  type: 'single',
  text: 'Capital of France?',
  options: [
    { id: 'a', text: 'Paris' },
    { id: 'b', text: 'Rome' },
    { id: 'c', text: 'Oslo' },
  ],
  correctOptionIds: ['a'],
  timeLimitSec: 20,
  points: 1000,
};
const multi: Question = {
  ...single,
  id: 'q2',
  type: 'multi',
  correctOptionIds: ['a', 'b'],
  imageUrl: 'https://x.test/a.png',
};
const tf: Question = {
  ...single,
  id: 'q3',
  type: 'tf',
  options: [
    { id: 't', text: 'True' },
    { id: 'f', text: 'False' },
  ],
  correctOptionIds: ['f'],
  points: 0,
};
const unfinished: Question = { ...single, text: '', correctOptionIds: [] };

type Agent = ReturnType<typeof agent>;
async function newHost(): Promise<Agent> {
  const host = agent();
  await host.post('/api/auth/register').send(newUser()).expect(201);
  return host;
}
async function newQuiz(host: Agent, questions: Question[] = [], title = 'Geography') {
  const created = await host.post('/api/quizzes').send({ title }).expect(201);
  const { id } = created.body as QuizDto;
  const res = await host.patch(`/api/quizzes/${id}`).send({ questions }).expect(200);
  return res.body as QuizDto;
}
const read = async (host: Agent, id: string) =>
  (await host.get(`/api/quizzes/${id}`).expect(200)).body as QuizDto;

describe('creating and editing', () => {
  it('creates an empty draft', async () => {
    const host = await newHost();
    const res = await host.post('/api/quizzes').send({ title: ' Geography ', description: 'EU' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      id: expect.any(String) as string,
      title: 'Geography',
      description: 'EU',
      status: 'draft',
      questions: [],
      createdAt: expect.any(String) as string,
      updatedAt: expect.any(String) as string,
    });
  });

  it('stores every question type unchanged and in order', async () => {
    const host = await newHost();
    const { id } = await newQuiz(host, [tf, single, multi]);
    expect((await read(host, id)).questions).toEqual([tf, single, multi]);
  });

  it('changes only the fields that were sent', async () => {
    const host = await newHost();
    const { id } = await newQuiz(host, [single]);
    await host.patch(`/api/quizzes/${id}`).send({ title: 'Renamed' }).expect(200);
    expect(await read(host, id)).toMatchObject({ title: 'Renamed', questions: [single] });
  });

  it('saves unfinished questions but refuses inconsistent ones', async () => {
    const host = await newHost();
    const { id } = await newQuiz(host, [unfinished]);
    const res = await host
      .patch(`/api/quizzes/${id}`)
      .send({ questions: [{ ...single, correctOptionIds: ['zz'] }] });
    expect(res.status).toBe(400);
    expect((await read(host, id)).questions).toEqual([unfinished]);
  });

  it('accepts the largest possible quiz', async () => {
    const host = await newHost();
    const text = (length: number) => '€'.repeat(length);
    const questions = Array.from({ length: QUIZ_LIMITS.questions }, (_, i) => ({
      ...multi,
      id: `q${i}`,
      text: text(QUIZ_LIMITS.questionText),
      options: ['a', 'b', 'c', 'd'].map((id) => ({ id, text: text(QUIZ_LIMITS.optionText) })),
    }));
    expect((await newQuiz(host, questions)).questions).toHaveLength(50);
  });
});

describe('publishing', () => {
  it('refuses an incomplete quiz and lists the problems', async () => {
    const host = await newHost();
    const quiz = await newQuiz(host, [single, { ...unfinished, id: 'q9' }]);
    const res = await host.post(`/api/quizzes/${quiz.id}/publish`);
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({
      ok: false,
      code: 'QUIZ_INCOMPLETE',
      problems: publishProblems(quiz),
    });
    expect((await read(host, quiz.id)).status).toBe('draft');
  });

  it('publishes a complete quiz', async () => {
    const host = await newHost();
    const { id } = await newQuiz(host, [single, multi, tf]);
    const res = await host.post(`/api/quizzes/${id}/publish`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, status: 'published' });
    expect((await read(host, id)).status).toBe('published');
  });

  it('stays published while complete, and becomes a draft when an edit breaks it', async () => {
    const host = await newHost();
    const { id } = await newQuiz(host, [single]);
    await host.post(`/api/quizzes/${id}/publish`).expect(200);
    const patch = async (body: object) =>
      ((await host.patch(`/api/quizzes/${id}`).send(body).expect(200)).body as QuizDto).status;
    expect(await patch({ questions: [single, tf] })).toBe('published');
    expect(await patch({ questions: [unfinished] })).toBe('draft');
    expect(await patch({ questions: [single] })).toBe('draft');
  });

  it('reports a conflict when the quiz changed between reading and saving', async () => {
    const host = await newHost();
    const { id } = await newQuiz(host, [single]);
    const stale = await QuizModel.findById(id).orFail();
    await host
      .patch(`/api/quizzes/${id}`)
      .send({ questions: [unfinished] })
      .expect(200);
    stale.status = 'published';
    await expect(stale.save()).rejects.toMatchObject({ name: 'VersionError' });
    const parallel = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        host.patch(`/api/quizzes/${id}`).send({ title: `Title ${i}` }),
      ),
    );
    const statuses = new Set(parallel.map((res) => res.status));
    expect([...statuses].every((status) => [200, 409].includes(status))).toBe(true);
    expect(statuses.has(200)).toBe(true);
  });
});

describe('duplicating and deleting', () => {
  it('copies a published quiz as a draft', async () => {
    const host = await newHost();
    const { id } = await newQuiz(host, [single, tf]);
    await host.post(`/api/quizzes/${id}/publish`).expect(200);
    const res = await host.post(`/api/quizzes/${id}/duplicate`);
    expect(res.status).toBe(201);
    const copy = res.body as QuizDto;
    expect(copy).toMatchObject({
      title: 'Geography (copy)',
      status: 'draft',
      questions: [single, tf],
    });
    expect(copy.id).not.toBe(id);
    expect(await read(host, id)).toMatchObject({ title: 'Geography', status: 'published' });
  });

  it('keeps the title of a copy within the limit', async () => {
    const host = await newHost();
    const { id } = await newQuiz(host, [], 'x'.repeat(QUIZ_LIMITS.title));
    const { title } = (await host.post(`/api/quizzes/${id}/duplicate`).expect(201)).body as QuizDto;
    expect(title).toHaveLength(QUIZ_LIMITS.title);
    expect(title).toMatch(/x \(copy\)$/);
  });

  it('deletes', async () => {
    const host = await newHost();
    const { id } = await newQuiz(host);
    await host.delete(`/api/quizzes/${id}`).expect(204);
    await host.get(`/api/quizzes/${id}`).expect(404);
    await host.delete(`/api/quizzes/${id}`).expect(404);
  });
});

describe('listing', () => {
  it('shows summaries, newest change first', async () => {
    const host = await newHost();
    const first = await newQuiz(host, [single, tf], 'First');
    await newQuiz(host, [], 'Second');
    await host.patch(`/api/quizzes/${first.id}`).send({ title: 'First!' }).expect(200);
    const list = (await host.get('/api/quizzes').expect(200)).body as QuizSummaryDto[];
    expect(list.map((q) => [q.title, q.questionCount])).toEqual([
      ['First!', 2],
      ['Second', 0],
    ]);
    expect(Object.keys(list[0] ?? {}).sort()).toEqual([
      'id',
      'questionCount',
      'status',
      'title',
      'updatedAt',
    ]);
  });
});

describe('ownership', () => {
  it("hides another host's quiz", async () => {
    const owner = await newHost();
    const other = await newHost();
    const quiz = await newQuiz(owner, [single]);
    const url = `/api/quizzes/${quiz.id}`;
    const responses = [
      await other.get(url),
      await other.patch(url).send({ title: 'Mine' }),
      await other.delete(url),
      await other.post(`${url}/duplicate`),
      await other.post(`${url}/publish`),
    ];
    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    }
    expect((await other.get('/api/quizzes')).body).toEqual([]);
    expect(await read(owner, quiz.id)).toEqual(quiz);
  });

  it('answers malformed ids with 404 and anonymous requests with 401', async () => {
    await (await newHost()).get('/api/quizzes/not-an-id').expect(404);
    await agent().get('/api/quizzes').expect(401);
    await agent().post('/api/quizzes').send({ title: 'x' }).expect(401);
  });
});
