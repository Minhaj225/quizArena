import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  ana,
  count,
  loggedIn,
  loggedOut,
  offline,
  renderApp,
  unauthorized,
  type Handlers,
} from './helpers/render';

/** Logged out until the login or registration succeeds. */
function server(): Handlers {
  let session = false;
  const start = () => {
    session = true;
    return { body: ana };
  };
  return {
    'GET /api/auth/me': () => (session ? { body: ana } : unauthorized),
    'POST /api/auth/refresh': () => unauthorized,
    'POST /api/auth/login': start,
    'POST /api/auth/register': start,
    'POST /api/auth/logout': () => {
      session = false;
      return { status: 204 };
    },
    'GET /api/quizzes': () => ({ body: [] }),
  };
}

type User = ReturnType<typeof renderApp>['user'];
async function logIn(user: User) {
  await user.type(await screen.findByLabelText('Email'), 'ana@example.com');
  await user.type(screen.getByLabelText('Password'), 'correct horse');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
}
const dashboard = () => screen.findByRole('heading', { name: 'Your quizzes' });

describe('protected pages', () => {
  it('sends a visitor to the login page and back afterwards', async () => {
    const { user } = renderApp('/dashboard', server());
    await screen.findByRole('heading', { name: 'Log in' });
    await logIn(user);
    await dashboard();
  });

  it.each(['//evil.test', '/\\evil.test', 'https://evil.test'])(
    'does not follow next=%s',
    async (next) => {
      const { user } = renderApp(`/login?next=${encodeURIComponent(next)}`, server());
      await logIn(user);
      await dashboard();
    },
  );

  it('offers a retry instead of the login page when the API is unreachable', async () => {
    const handlers: Handlers = { ...loggedIn, 'GET /api/quizzes': () => ({ body: [] }) };
    handlers['GET /api/auth/me'] = offline;
    const { user } = renderApp('/dashboard', handlers);
    await screen.findByText("Can't reach the server. Check your connection.");
    expect(screen.queryByRole('heading', { name: 'Log in' })).toBeNull();
    handlers['GET /api/auth/me'] = () => ({ body: ana });
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await dashboard();
  });

  it('logs out to the landing page and protects the dashboard again', async () => {
    const { user } = renderApp('/login', server());
    await logIn(user);
    await dashboard();
    await user.click(screen.getByRole('button', { name: 'Log out' }));
    await user.click(await screen.findByRole('link', { name: 'Host a quiz' }));
    await screen.findByRole('heading', { name: 'Log in' });
  });
});

describe('login form', () => {
  it("shows the server's message", async () => {
    const { user, calls } = renderApp('/login', {
      ...loggedOut,
      'POST /api/auth/login': () => ({
        status: 401,
        body: { ok: false, code: 'UNAUTHORIZED', message: 'Wrong email or password' },
      }),
    });
    await logIn(user);
    expect((await screen.findByRole('alert')).textContent).toBe('Wrong email or password');
    expect(count(calls, 'POST /api/auth/refresh')).toBe(0);
  });

  it('explains when the browser refuses the session cookie', async () => {
    const { user } = renderApp('/login', {
      ...loggedOut,
      'POST /api/auth/login': () => ({ body: ana }),
    });
    await logIn(user);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Your browser blocked the sign-in cookie. Use Chrome or Firefox in a normal window.',
    );
  });
});

describe('registration form', () => {
  async function register(user: User, password: string) {
    await user.type(await screen.findByLabelText('Name'), 'Ana');
    await user.type(screen.getByLabelText('Email'), 'ana@example.com');
    await user.type(screen.getByLabelText('Password'), password);
    await user.click(screen.getByRole('button', { name: 'Create account' }));
  }
  const describedBy = (label: string) => {
    const id = screen.getByLabelText(label).getAttribute('aria-describedby') ?? '';
    return document.getElementById(id)?.textContent;
  };

  it('creates the account and opens the dashboard', async () => {
    const { user } = renderApp('/register', server());
    await register(user, 'correct horse');
    await dashboard();
  });

  it('checks the password before sending anything', async () => {
    const { user, calls } = renderApp('/register', server());
    await register(user, 'short');
    await waitFor(() => expect(describedBy('Password')).toBe('Use at least 8 characters'));
    expect(count(calls, 'POST /api/auth/register')).toBe(0);
  });

  it('shows a taken email at the email field', async () => {
    const message = 'An account with this email already exists';
    const { user } = renderApp('/register', {
      ...server(),
      'POST /api/auth/register': () => ({
        status: 409,
        body: { ok: false, code: 'EMAIL_TAKEN', message, field: 'email' },
      }),
    });
    await register(user, 'correct horse');
    await waitFor(() => expect(describedBy('Email')).toBe(message));
  });
});

describe('unknown pages', () => {
  it('offers a way back', async () => {
    renderApp('/nope', loggedOut);
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
  });
});
