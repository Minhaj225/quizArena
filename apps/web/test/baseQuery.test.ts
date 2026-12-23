import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api/api';
import { createStore } from '../src/store';
import { ana, count, offline, stubFetch, unauthorized, type Handlers } from './helpers/render';

const refresh = 'POST /api/auth/refresh';

/** Answers 401 until a refresh has succeeded. */
function expiredSession(): Handlers {
  let valid = false;
  const guarded = (body: unknown) => () => (valid ? { body } : unauthorized);
  return {
    'GET /api/auth/me': guarded(ana),
    'GET /api/quizzes': guarded([]),
    'GET /api/quizzes/q1': guarded({ id: 'q1' }),
    [refresh]: async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      valid = true;
      return { status: 204 };
    },
  };
}

const { getMe, listQuizzes, getQuiz, login } = api.endpoints;
const me = (store: ReturnType<typeof createStore>) => getMe.select()(store.getState());

describe('session refresh', () => {
  it('refreshes once for parallel requests and repeats them', async () => {
    const calls = stubFetch(expiredSession());
    const { dispatch } = createStore();
    const results = await Promise.all([
      dispatch(getMe.initiate()),
      dispatch(listQuizzes.initiate()),
      dispatch(getQuiz.initiate('q1')),
    ]);
    expect(results.map((r) => r.data)).toEqual([ana, [], { id: 'q1' }]);
    expect(count(calls, refresh)).toBe(1);
  });

  it('marks the host as logged out when the refresh is refused', async () => {
    const handlers = expiredSession();
    stubFetch(handlers);
    const store = createStore();
    await store.dispatch(getMe.initiate());
    expect(me(store).data).toEqual(ana);

    handlers['GET /api/quizzes'] = () => unauthorized;
    handlers[refresh] = () => unauthorized;
    await store.dispatch(listQuizzes.initiate());
    expect(me(store).data).toBeNull();
  });

  it.each([
    ['a network failure', offline],
    ['a server error', () => ({ status: 503, body: {} })],
  ])('keeps the session when the refresh ends in %s', async (_name, failure) => {
    const handlers = expiredSession();
    stubFetch(handlers);
    const store = createStore();
    await store.dispatch(getMe.initiate());

    handlers['GET /api/quizzes'] = () => unauthorized;
    handlers[refresh] = failure;
    const { error } = await store.dispatch(listQuizzes.initiate());
    expect(error).toMatchObject({ status: failure === offline ? 'FETCH_ERROR' : 503 });
    expect(me(store).data).toEqual(ana);
  });

  it('does not refresh after a wrong password', async () => {
    const calls = stubFetch({ 'POST /api/auth/login': () => unauthorized });
    const { dispatch } = createStore();
    await dispatch(login.initiate({ email: 'a@b.co', password: 'x' }));
    expect(count(calls, refresh)).toBe(0);
  });
});

describe('requests that never answer', () => {
  afterEach(() => void vi.useRealTimers());

  // Seen in Firefox when the connection drops: the request neither completes nor fails.
  it('fail after 20 seconds', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', ({ signal }: Request) => {
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason as Error));
      });
    });
    const result = createStore().dispatch(
      api.endpoints.updateQuiz.initiate({ id: 'q1', body: { title: 'New' } }),
    );
    const settled = vi.fn();
    void result.then(settled);
    await vi.advanceTimersByTimeAsync(19_000);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await result).error).toMatchObject({ status: 'TIMEOUT_ERROR' });
  });
});
