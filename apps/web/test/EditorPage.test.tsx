import {
  publishProblems,
  UpdateQuizSchema,
  type Question,
  type QuizDto,
  type UpdateQuizBody,
} from '@quizarena/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ana, count, loggedIn, renderApp, unauthorized, type Handlers } from './helpers/render';

const PATCH = 'PATCH /api/quizzes/quiz1';
const PUBLISH = 'POST /api/quizzes/quiz1/publish';
const now = '2026-12-23T10:00:00.000Z';

const question = (id: string, change: Partial<Question> = {}): Question => ({
  id,
  type: 'single',
  text: `Text ${id}`,
  options: [
    { id: 'a', text: 'Paris' },
    { id: 'b', text: 'Rome' },
  ],
  correctOptionIds: ['a'],
  timeLimitSec: 20,
  points: 1000,
  ...change,
});

/** Behaves like the quiz API for one quiz. */
function server(change: Partial<QuizDto> = {}) {
  let quiz: QuizDto = {
    id: 'quiz1',
    title: 'Geography',
    description: '',
    status: 'draft',
    questions: [],
    createdAt: now,
    updatedAt: now,
    ...change,
  };
  const handlers: Handlers = {
    ...loggedIn,
    'GET /api/quizzes': () => ({
      body: [{ ...quiz, questions: undefined, questionCount: quiz.questions.length }],
    }),
    'GET /api/quizzes/quiz1': () => ({ body: quiz }),
    [PATCH]: ({ body }) => {
      quiz = { ...quiz, ...UpdateQuizSchema.parse(body) };
      if (publishProblems(quiz).length > 0) quiz.status = 'draft';
      return { body: quiz };
    },
    [PUBLISH]: () => {
      quiz = { ...quiz, status: 'published' };
      return { body: quiz };
    },
  };
  return handlers;
}

const open = async (handlers: Handlers) => {
  const app = renderApp('/quizzes/quiz1/edit', handlers);
  await screen.findByLabelText('Title');
  return app;
};
const save = () => fireEvent.keyDown(window, { key: 's', ctrlKey: true });
const saveStatus = () => screen.getByRole('status').textContent;
const saved = () => waitFor(() => expect(saveStatus()).toBe('Saved'));
const patches = (calls: { key: string; body: unknown }[]) =>
  calls.filter((c) => c.key === PATCH).map((c) => c.body as UpdateQuizBody);
const listed = () =>
  within(screen.getByRole('list', { name: 'Questions' }))
    // The name is what is visible, for people who control the page by voice.
    .getAllByRole('button', { name: /^\d/ })
    .map((b) => b.textContent);

describe('editing', () => {
  it('builds one question of each type and saves them with Ctrl+S', async () => {
    const { user, calls } = await open(server());
    await user.click(screen.getByRole('button', { name: 'Single answer' }));
    await user.type(screen.getByLabelText('Question'), 'Capital of France?');
    await user.type(screen.getByLabelText('Option 1'), 'Paris');
    await user.type(screen.getByLabelText('Option 2'), 'Rome');
    await user.click(screen.getByRole('button', { name: 'Delete option 4' }));
    await user.click(screen.getByRole('button', { name: 'Delete option 3' }));
    await user.click(screen.getByRole('radio', { name: 'Option 2 is correct' }));
    await user.click(screen.getByRole('radio', { name: 'Option 1 is correct' }));
    await user.selectOptions(screen.getByLabelText('Time limit'), '60 seconds');
    await user.selectOptions(screen.getByLabelText('Points'), '2000');

    await user.click(screen.getByRole('button', { name: 'Multiple answers' }));
    await user.click(screen.getByRole('checkbox', { name: 'Option 1 is correct' }));
    await user.click(screen.getByRole('checkbox', { name: 'Option 3 is correct' }));

    await user.click(screen.getByRole('button', { name: 'True or false' }));
    await user.click(screen.getByRole('radio', { name: 'False is correct' }));

    expect(saveStatus()).toBe('Unsaved changes');
    // False: the browser's own save dialog is suppressed.
    expect(save()).toBe(false);
    await saved();

    const body = patches(calls).at(-1);
    expect(UpdateQuizSchema.safeParse(body).success).toBe(true);
    const [single, multi, tf] = body?.questions as [Question, Question, Question];
    const correct = (q: Question) =>
      q.correctOptionIds.map((id) => q.options.findIndex((o) => o.id === id));
    expect(single).toMatchObject({
      type: 'single',
      text: 'Capital of France?',
      options: [{ text: 'Paris' }, { text: 'Rome' }],
      timeLimitSec: 60,
      points: 2000,
    });
    expect(correct(single)).toEqual([0]);
    expect(correct(multi)).toEqual([0, 2]);
    expect(tf.options.map((o) => o.text)).toEqual(['True', 'False']);
    expect(correct(tf)).toEqual([1]);
  });

  it('reorders with Alt+arrows and with the buttons', async () => {
    const { user } = await open(server({ questions: [question('q1'), question('q2')] }));
    expect(listed()).toEqual(['1Text q1', '2Text q2']);
    fireEvent.keyDown(window, { key: 'ArrowDown', altKey: true });
    expect(listed()).toEqual(['1Text q2', '2Text q1']);
    fireEvent.keyDown(window, { key: 'ArrowUp', altKey: true });
    expect(listed()).toEqual(['1Text q1', '2Text q2']);
    await user.click(screen.getByRole('button', { name: 'Move question 2 up' }));
    expect(listed()).toEqual(['1Text q2', '2Text q1']);
  });

  it('duplicates and deletes questions', async () => {
    const { user } = await open(server({ questions: [question('q1', { text: '' })] }));
    await user.click(screen.getByRole('button', { name: 'Duplicate question' }));
    expect(listed()).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Delete question' }));
    expect(listed()).toHaveLength(1);
  });

  it('reports a failed save', async () => {
    const handlers = server();
    handlers[PATCH] = () => ({ status: 500, body: {} });
    const { user } = await open(handlers);
    await user.type(screen.getByLabelText('Title'), '!');
    save();
    await waitFor(() => expect(saveStatus()).toBe("Couldn't save. Press Ctrl+S to try again."));
  });

  it('keeps an edit when the host leaves straight away and comes back', async () => {
    const { user, calls } = await open(server());
    await user.type(screen.getByLabelText('Title'), ' of Europe');
    await user.click(screen.getByRole('link', { name: 'QuizArena' }));
    await user.click(await screen.findByRole('link', { name: 'Geography of Europe' }));
    const title = await screen.findByLabelText<HTMLInputElement>('Title');
    expect(title.value).toBe('Geography of Europe');
    expect(patches(calls)).toHaveLength(1);
  });

  it('says when the quiz does not exist', async () => {
    renderApp('/quizzes/nope/edit', loggedIn);
    await screen.findByRole('heading', { name: 'Quiz not found' });
    const link = screen.getByRole('link', { name: 'Go to your quizzes' });
    expect(link.getAttribute('href')).toBe('/dashboard');
  });
});

describe('publishing', () => {
  const publish = () => screen.getByRole('button', { name: 'Publish' });

  it('lists what is missing and leads to the question', async () => {
    const { user, calls } = await open(
      server({ questions: [question('q1'), question('q2', { text: '' })] }),
    );
    await user.click(publish());
    await user.click(
      await screen.findByRole('button', { name: 'Question 2: add the question text' }),
    );
    const text = screen.getByLabelText<HTMLTextAreaElement>('Question');
    expect(text.value).toBe('');
    expect(count(calls, PUBLISH)).toBe(0);

    await user.type(text, 'Now it has one');
    expect(screen.queryByText('Question 2: add the question text')).toBeNull();
  });

  it('saves unsaved edits first', async () => {
    const { user, calls } = await open(server({ questions: [question('q1')] }));
    await user.type(screen.getByLabelText('Title'), '!');
    await user.click(publish());
    await screen.findByText('Published');
    const writes = calls.map((c) => c.key).filter((key) => key === PATCH || key === PUBLISH);
    expect(writes).toEqual([PATCH, PUBLISH]);
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
  });

  it('does not publish when saving fails', async () => {
    const handlers = server({ questions: [question('q1')] });
    handlers[PATCH] = () => ({ status: 500, body: {} });
    const { user, calls } = await open(handlers);
    await user.type(screen.getByLabelText('Title'), '!');
    await user.click(publish());
    await screen.findByText('Not published, because the latest changes could not be saved.');
    expect(count(calls, PUBLISH)).toBe(0);
  });

  it('shows why the server refused', async () => {
    const handlers = server({ questions: [question('q1')] });
    const message = 'The quiz was changed at the same time. Try again.';
    handlers[PUBLISH] = () => ({ status: 409, body: { ok: false, code: 'CONFLICT', message } });
    const { user } = await open(handlers);
    await user.click(publish());
    await screen.findByText(message);
  });

  it('says so when an edit turns a published quiz back into a draft', async () => {
    const { user } = await open(server({ status: 'published', questions: [question('q1')] }));
    await user.clear(screen.getByLabelText('Question'));
    save();
    await screen.findByText('Moved back to draft: finish the questions, then publish again.');
    await user.type(screen.getByLabelText('Question'), 'Better');
    await user.click(publish());
    await screen.findByText('Published');
    expect(screen.queryByText(/Moved back to draft/)).toBeNull();
  });
});

describe('unsaved work', () => {
  const titleField = () => screen.findByLabelText<HTMLInputElement>('Title');
  type User = Awaited<ReturnType<typeof open>>['user'];
  const leave = (user: User) => user.click(screen.getByRole('link', { name: 'QuizArena' }));
  const reopen = async (user: User) =>
    user.click(await screen.findByRole('link', { name: /^Geography/ }));
  const logOut = (user: User) => user.click(screen.getByRole('button', { name: 'Log out' }));

  /** The PATCH handler, but every reply waits until `release` is called. */
  function slowSaves(handlers: Handlers) {
    const reply = handlers[PATCH];
    const waiting: (() => void)[] = [];
    handlers[PATCH] = async (call) => {
      await new Promise<void>((resolve) => waiting.push(resolve));
      return reply?.(call) ?? {};
    };
    return {
      release: async () => {
        await waitFor(() => expect(waiting).toHaveLength(1));
        waiting.shift()?.();
      },
    };
  }

  it('is saved before logging out', async () => {
    const handlers = server();
    handlers['POST /api/auth/logout'] = () => ({ status: 204 });
    const { user, calls } = await open(handlers);
    await user.type(await titleField(), '!');
    await logOut(user);
    await screen.findByRole('link', { name: 'Host a quiz' });
    const writes = calls.map((c) => c.key).filter((key) => !key.startsWith('GET'));
    expect(writes).toEqual([PATCH, 'POST /api/auth/logout']);
  });

  it('asks before logging out when it cannot be saved', async () => {
    const handlers = server();
    handlers[PATCH] = () => ({ status: 500, body: {} });
    handlers['POST /api/auth/logout'] = () => ({ status: 204 });
    const confirm = vi.fn(() => false);
    const { user, calls } = await open(handlers);
    vi.stubGlobal('confirm', confirm);
    await user.type(await titleField(), '!');
    await logOut(user);
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(count(calls, 'POST /api/auth/logout')).toBe(0);
    expect((await titleField()).value).toBe('Geography!');
    confirm.mockReturnValue(true);
    await logOut(user);
    await screen.findByRole('link', { name: 'Host a quiz' });
  });

  it('survives leaving during a slow save, and later edits win', async () => {
    const handlers = server();
    const { release } = slowSaves(handlers);
    const { user, calls } = await open(handlers);
    await user.type(await titleField(), 'A');
    save();
    await user.type(await titleField(), 'B');
    await leave(user);
    await reopen(user);
    expect((await titleField()).value).toBe('GeographyAB');
    await user.type(await titleField(), 'C');
    save();
    // One at a time and in order, although two editors sent them.
    for (const titles of [['A'], ['A', 'AB'], ['A', 'AB', 'ABC']]) {
      await waitFor(() =>
        expect(patches(calls).map((b) => b.title)).toEqual(titles.map((t) => `Geography${t}`)),
      );
      await release();
    }
    await saved();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(patches(calls)).toHaveLength(3);
  });

  it('survives leaving after a failed save', async () => {
    const handlers = server();
    const working = handlers[PATCH] as NonNullable<Handlers[string]>;
    handlers[PATCH] = () => ({ status: 500, body: {} });
    const { user, calls } = await open(handlers);
    await user.type(await titleField(), '!');
    await leave(user);
    await reopen(user);
    expect((await titleField()).value).toBe('Geography!');
    expect(saveStatus()).toBe('Unsaved changes');
    handlers[PATCH] = working;
    save();
    await saved();
    expect(patches(calls).at(-1)?.title).toBe('Geography!');

    // Saved now, so the server's version counts again.
    expect(Object.keys(sessionStorage)).toEqual([]);
  });

  it.each([
    ['restored for the same host', 'u1', 'Geography!'],
    ['not shown to another host', 'u2', 'Geography'],
  ])('is %s after the session ended', async (_name, nextId, expected) => {
    const handlers = server();
    const working = handlers[PATCH] as NonNullable<Handlers[string]>;
    let me: object | null = ana;
    handlers['GET /api/auth/me'] = () => (me ? { body: me } : unauthorized);
    handlers['POST /api/auth/refresh'] = () => unauthorized;
    handlers['POST /api/auth/login'] = () => {
      me = { ...ana, id: nextId };
      handlers[PATCH] = working;
      return { body: me };
    };
    const { user } = await open(handlers);
    me = null;
    handlers[PATCH] = () => unauthorized;
    await user.type(await titleField(), '!');
    save();
    await user.type(await screen.findByLabelText('Email'), 'ana@example.com');
    await user.type(screen.getByLabelText('Password'), 'correct horse');
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect((await titleField()).value).toBe(expected);
  });
});

describe('closing the tab after leaving the editor', () => {
  const closing = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const down = () => ({ status: 500, body: {} });

  /** Leaves for the dashboard with an edit that cannot be saved. */
  async function leftUnsaved(more: Handlers = {}) {
    const handlers: Handlers = { ...server(), ...more };
    const working = handlers[PATCH] as Handlers[string];
    handlers[PATCH] = down;
    const app = await open(handlers);
    await app.user.type(screen.getByLabelText('Title'), '!');
    await app.user.click(screen.getByRole('link', { name: 'QuizArena' }));
    await screen.findByRole('heading', { name: 'Your quizzes' });
    await waitFor(() => expect(count(app.calls, PATCH)).toBeGreaterThan(0));
    await waitFor(() => expect(closing()).toBe(true));
    return { ...app, handlers, repair: () => (handlers[PATCH] = working) };
  }

  it('warns until the edit is saved after all', async () => {
    const { user, repair } = await leftUnsaved();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(closing()).toBe(true);
    repair();
    await user.click(screen.getByRole('link', { name: 'Geography' }));
    await screen.findByLabelText('Title');
    save();
    await saved();
    expect(closing()).toBe(false);
  });

  it('does not warn about a quiz that was deleted', async () => {
    const { user } = await leftUnsaved({
      'DELETE /api/quizzes/quiz1': () => ({ status: 204 }),
    });
    vi.stubGlobal('confirm', () => true);
    await user.click(screen.getByRole('button', { name: 'Delete Geography' }));
    await waitFor(() => expect(closing()).toBe(false));
  });

  it('does not warn after logging out', async () => {
    const { user } = await leftUnsaved({ 'POST /api/auth/logout': () => ({ status: 204 }) });
    const confirm = vi.fn(() => true);
    vi.stubGlobal('confirm', confirm);
    await user.click(screen.getByRole('button', { name: 'Log out' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull());
    expect(closing()).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
  });
});
