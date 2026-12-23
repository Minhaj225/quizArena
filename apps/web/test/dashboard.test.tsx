import type { GameSummaryDto, QuizDto, QuizSummaryDto } from '@quizarena/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { api } from '../src/api/api';
import { createStore } from '../src/store';
import { count, loggedIn, renderApp, stubFetch, type Handlers } from './helpers/render';

const now = '2026-12-23T10:00:00.000Z';
const summary = (change: Partial<QuizSummaryDto>): QuizSummaryDto => ({
  id: 'q1',
  title: 'Geography',
  status: 'published',
  questionCount: 5,
  updatedAt: now,
  ...change,
});
const quiz: QuizDto = {
  id: 'q1',
  title: 'Geography',
  description: '',
  status: 'published',
  questions: [],
  createdAt: now,
  updatedAt: now,
};

/** A small quiz list that reacts to writes. */
function server(quizzes: QuizSummaryDto[]): Handlers {
  return {
    ...loggedIn,
    'GET /api/quizzes': () => ({ body: quizzes }),
    'DELETE /api/quizzes/q1': () => {
      quizzes = quizzes.filter((q) => q.id !== 'q1');
      return { status: 204 };
    },
    'POST /api/quizzes/q1/duplicate': () => {
      quizzes = [summary({ id: 'q2', title: 'Geography (copy)', status: 'draft' }), ...quizzes];
      return { status: 201, body: quiz };
    },
  };
}

describe('dashboard', () => {
  it('lists title, status and number of questions', async () => {
    renderApp(
      '/dashboard',
      server([summary({}), summary({ id: 'q2', title: '', status: 'draft', questionCount: 1 })]),
    );
    const [first, second] = await screen.findAllByRole('listitem');
    expect(first?.textContent).toContain('Geography');
    expect(first?.textContent).toContain('Published');
    expect(first?.textContent).toContain('5 questions');
    expect(second?.textContent).toContain('Untitled quiz');
    expect(second?.textContent).toContain('Draft');
    expect(second?.textContent).toMatch(/1 question(?!s)/);
    const link = within(first as HTMLElement).getByRole('link', { name: 'Geography' });
    expect(link.getAttribute('href')).toBe('/quizzes/q1/edit');
  });

  it('invites to create the first quiz', async () => {
    renderApp('/dashboard', server([]));
    const link = await screen.findByRole('link', { name: 'Create your first quiz' });
    expect(link.getAttribute('href')).toBe('/quizzes/new');
  });

  it('deletes only after a confirmation', async () => {
    const { user, calls } = renderApp('/dashboard', server([summary({})]));
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    await user.click(await screen.findByRole('button', { name: 'Delete Geography' }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(count(calls, 'DELETE /api/quizzes/q1')).toBe(0);

    confirm.mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: 'Delete Geography' }));
    await screen.findByRole('link', { name: 'Create your first quiz' });
    expect(count(calls, 'DELETE /api/quizzes/q1')).toBe(1);
  });

  it('shows the copy after duplicating', async () => {
    const { user } = renderApp('/dashboard', server([summary({})]));
    await user.click(await screen.findByRole('button', { name: 'Duplicate Geography' }));
    await screen.findByRole('link', { name: 'Geography (copy)' });
  });

  it('makes one copy when two clicks come in quick succession', async () => {
    const { calls } = renderApp('/dashboard', server([summary({})]));
    const button = await screen.findByRole('button', { name: 'Duplicate Geography' });
    // In one act(), so React cannot disable the button between the clicks.
    act(() => {
      button.click();
      button.click();
    });
    await screen.findByRole('link', { name: 'Geography (copy)' });
    expect(count(calls, 'POST /api/quizzes/q1/duplicate')).toBe(1);
  });

  it('says so when an action fails', async () => {
    const handlers = server([summary({})]);
    handlers['POST /api/quizzes/q1/duplicate'] = () => ({ status: 500, body: {} });
    const { user } = renderApp('/dashboard', handlers);
    await user.click(await screen.findByRole('button', { name: 'Duplicate Geography' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Something went wrong. Try again.');
  });
});

describe('past games', () => {
  const past = (change: Partial<GameSummaryDto>): GameSummaryDto => ({
    ...{ id: 'g1', title: 'Geography', status: 'ended', startedAt: now, endedAt: now },
    ...{ playerCount: 12, questionCount: 5, ...change },
  });
  const list = () => screen.findByRole('list', { name: 'Past games' });

  it('lists them with a link to their results', async () => {
    const games = [past({}), past({ id: 'g2', title: ' ', status: 'aborted', playerCount: 1 })];
    renderApp('/dashboard', { ...server([]), 'GET /api/games': () => ({ body: games }) });
    const [first, second] = within(await list()).getAllByRole('listitem');
    expect(first?.textContent).toContain('12 players');
    expect(first?.textContent).toContain('2026');
    expect(first?.textContent).not.toContain('Ended early');
    expect(second?.textContent).toContain('Untitled quiz');
    expect(second?.textContent).toMatch(/1 player(?!s)/);
    expect(second?.textContent).toContain('Ended early');
    const link = within(first as HTMLElement).getByRole('link', { name: 'Geography' });
    expect(link.getAttribute('href')).toBe('/games/g1');
  });

  it('explains the empty list', async () => {
    renderApp('/dashboard', server([summary({})]));
    expect(await screen.findByText('Results appear here when a game has ended.')).toBeTruthy();
  });

  it('asks again on every visit, because a game may have ended since', async () => {
    const { calls, user } = renderApp('/dashboard', {
      ...server([]),
      'GET /api/games': () => ({ body: [past({})] }),
    });
    await user.click(await screen.findByRole('link', { name: 'Create your first quiz' }));
    await user.click(await screen.findByRole('link', { name: 'QuizArena' }));
    await list();
    await waitFor(() => expect(count(calls, 'GET /api/games')).toBe(2));
  });

  it.each([
    ['GET /api/games', 'Geography (quiz)'],
    ['GET /api/quizzes', 'Geography (game)'],
  ])('shows the other list when %s fails', async (failing, name) => {
    renderApp('/dashboard', {
      ...server([summary({ title: 'Geography (quiz)' })]),
      'GET /api/games': () => ({ body: [past({ title: 'Geography (game)' })] }),
      [failing]: () => ({ status: 500, body: {} }),
    });
    expect(await screen.findByRole('link', { name })).toBeTruthy();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('new quiz', () => {
  it('creates one quiz, even on a double click, and opens the editor', async () => {
    const { user, calls } = renderApp('/quizzes/new', {
      ...loggedIn,
      'POST /api/quizzes': () => ({ status: 201, body: { ...quiz, status: 'draft' } }),
      'GET /api/quizzes/q1': () => ({ body: { ...quiz, status: 'draft' } }),
    });
    await user.type(await screen.findByLabelText('Title'), 'Geography');
    await user.type(screen.getByLabelText('Description (optional)'), 'EU');
    await user.dblClick(screen.getByRole('button', { name: 'Create quiz' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Create quiz' })).toBeNull());
    const posts = calls.filter((c) => c.key === 'POST /api/quizzes');
    expect(posts.map((c) => c.body)).toEqual([{ title: 'Geography', description: 'EU' }]);
  });

  it('creates one quiz when two clicks come in quick succession', async () => {
    const { user, calls } = renderApp('/quizzes/new', {
      ...loggedIn,
      'POST /api/quizzes': () => ({ status: 201, body: quiz }),
      'GET /api/quizzes/q1': () => ({ body: quiz }),
    });
    await user.type(await screen.findByLabelText('Title'), 'Geography');
    const button = screen.getByRole('button', { name: 'Create quiz' });
    // In one act(), so React cannot disable the button between the clicks.
    act(() => {
      button.click();
      button.click();
    });
    await screen.findByRole('button', { name: 'True or false' });
    expect(count(calls, 'POST /api/quizzes')).toBe(1);
  });

  it('can be sent again after a failure', async () => {
    const { user, calls } = renderApp('/quizzes/new', {
      ...loggedIn,
      'POST /api/quizzes': () => ({ status: 500, body: {} }),
    });
    await user.type(await screen.findByLabelText('Title'), 'Geography');
    await user.click(screen.getByRole('button', { name: 'Create quiz' }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Create quiz' }));
    await waitFor(() => expect(count(calls, 'POST /api/quizzes')).toBe(2));
  });

  it('needs a title', async () => {
    const { user, calls } = renderApp('/quizzes/new', loggedIn);
    await user.click(await screen.findByRole('button', { name: 'Create quiz' }));
    await screen.findByText('Enter a title');
    expect(count(calls, 'POST /api/quizzes')).toBe(0);
  });
});

describe('updateQuiz and the cached quiz', () => {
  const { getQuiz, updateQuiz } = api.endpoints;
  const cached = (store: ReturnType<typeof createStore>) =>
    getQuiz.select('q1')(store.getState()).data;

  it('changes when the server has accepted the edit', async () => {
    stubFetch({
      'GET /api/quizzes/q1': () => ({ body: quiz }),
      'PATCH /api/quizzes/q1': () => ({
        body: { ...quiz, title: 'New', status: 'draft', updatedAt: 'later' },
      }),
    });
    const store = createStore();
    await store.dispatch(getQuiz.initiate('q1'));
    const saving = store.dispatch(updateQuiz.initiate({ id: 'q1', body: { title: 'New' } }));
    expect(cached(store)?.title).toBe('Geography');
    await saving;
    expect(cached(store)).toMatchObject({ title: 'New', status: 'draft', updatedAt: 'later' });
  });

  it('stays as it was when saving fails', async () => {
    stubFetch({
      'GET /api/quizzes/q1': () => ({ body: quiz }),
      'PATCH /api/quizzes/q1': () => ({ status: 500, body: {} }),
    });
    const store = createStore();
    await store.dispatch(getQuiz.initiate('q1'));
    await store.dispatch(updateQuiz.initiate({ id: 'q1', body: { title: 'New' } }));
    expect(cached(store)).toEqual(quiz);
  });

  it('takes the status from a publish without loading the quiz again', async () => {
    const calls = stubFetch({
      'GET /api/quizzes/q1': () => ({ body: { ...quiz, status: 'draft' } }),
      'POST /api/quizzes/q1/publish': () => ({ body: { ...quiz, updatedAt: 'later' } }),
    });
    const store = createStore();
    await store.dispatch(getQuiz.initiate('q1'));
    await store.dispatch(api.endpoints.publishQuiz.initiate('q1'));
    expect(cached(store)).toMatchObject({ status: 'published', updatedAt: 'later' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(count(calls, 'GET /api/quizzes/q1')).toBe(1);
  });
});
