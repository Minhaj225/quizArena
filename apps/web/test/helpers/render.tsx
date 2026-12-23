import { cleanup, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { afterEach, vi } from 'vitest';
import { App } from '../../src/App';
import { createStore } from '../../src/store';

/** `text` is sent as it is, and `body` as JSON. */
export type Reply = { status?: number; body?: unknown; text?: string };
type Handler = (call: Call) => Reply | Promise<Reply>;
/** Keys look like "GET /api/quizzes". Unlisted requests answer 404. */
export type Handlers = Record<string, Handler>;
export type Call = { key: string; body: unknown };

export const ana = { id: 'u1', email: 'ana@example.com', name: 'Ana' };
export const unauthorized: Reply = {
  status: 401,
  body: { ok: false, code: 'UNAUTHORIZED', message: 'Please log in' },
};
export const offline = (): never => {
  throw new TypeError('Failed to fetch');
};
export const loggedIn: Handlers = {
  'GET /api/auth/me': () => ({ body: ana }),
  'GET /api/games': () => ({ body: [] }),
};
export const loggedOut: Handlers = {
  'GET /api/auth/me': () => unauthorized,
  'POST /api/auth/refresh': () => unauthorized,
};

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});

/** Replaces the network. Change `handlers` during a test to change the answers. */
export function stubFetch(handlers: Handlers): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (input: Request) => {
    const request = input.clone();
    const text = await request.text();
    const key = `${request.method} ${new URL(request.url).pathname}`;
    const call: Call = { key, body: text ? (JSON.parse(text) as unknown) : undefined };
    calls.push(call);
    const {
      status = 200,
      body,
      text: plain,
    } = (await handlers[key]?.(call)) ?? {
      status: 404,
      body: { ok: false, code: 'NOT_FOUND', message: 'Route not found' },
    };
    if (status === 204) return new Response(null, { status });
    if (plain !== undefined) return new Response(plain, { status });
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  return calls;
}

export function renderApp(
  path: string,
  handlers: Handlers,
  deps: Parameters<typeof createStore>[0] = {},
) {
  const calls = stubFetch(handlers);
  const store = createStore(deps);
  const view = render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </Provider>,
  );
  return { ...view, store, calls, user: userEvent.setup() };
}

export const count = (calls: Call[], key: string) => calls.filter((c) => c.key === key).length;
