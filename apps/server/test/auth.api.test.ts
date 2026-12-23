import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { UserModel } from '../src/models/user.js';
import { newUser, randomIp, testApi } from './helpers/testApi.js';
import { TEST_ORIGIN } from './helpers/testConfig.js';
import { useTestDb } from './helpers/testDb.js';

useTestDb('auth');
const { agent, app } = testApi();
const crossSite = testApi({
  env: { COOKIE_SAMESITE: 'none', COOKIE_SECURE: 'true' },
});

type Reply = { headers: Record<string, unknown> };
function cookie(res: Reply, name: string): string {
  const all = (res.headers['set-cookie'] ?? []) as string[];
  return all.find((c) => c.startsWith(`${name}=`)) ?? '';
}
const pair = (setCookie: string) => setCookie.split(';')[0] ?? '';

describe('POST /api/auth/register', () => {
  it('creates the account and sets both cookies', async () => {
    const user = newUser();
    const res = await agent().post('/api/auth/register').send(user);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ id: expect.any(String) as string, email: user.email, name: 'Ana' });
    expect(cookie(res, 'access')).toMatch(/^access=.+; Max-Age=900; Path=\/; .*HttpOnly/);
    expect(cookie(res, 'refresh')).toMatch(
      /^refresh=.+; Max-Age=604800; Path=\/api\/auth; .*HttpOnly/,
    );
    for (const name of ['access', 'refresh']) {
      expect(cookie(res, name)).toMatch(/SameSite=Lax/);
      expect(cookie(res, name)).not.toMatch(/Domain|Secure/);
    }
  });

  it('sets Secure cross-site cookies during the interim setup', async () => {
    const res = await crossSite.agent().post('/api/auth/register').send(newUser());
    for (const name of ['access', 'refresh']) {
      expect(cookie(res, name)).toMatch(/Secure/);
      expect(cookie(res, name)).toMatch(/SameSite=None/);
    }
  });

  it('refuses a second account with the same email in another case', async () => {
    const user = newUser();
    await agent().post('/api/auth/register').send(user).expect(201);
    const res = await agent()
      .post('/api/auth/register')
      .send({ ...user, email: user.email.toUpperCase() });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ ok: false, code: 'EMAIL_TAKEN' });
  });

  it('creates one account when two requests race', async () => {
    const user = newUser();
    const results = await Promise.all(
      [agent(), agent()].map((a) => a.post('/api/auth/register').send(user)),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await UserModel.countDocuments({ email: user.email })).toBe(1);
  });

  it('names the invalid field', async () => {
    const res = await agent()
      .post('/api/auth/register')
      .send({ ...newUser(), password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      ok: false,
      code: 'BAD_REQUEST',
      message: 'Use at least 8 characters',
      field: 'password',
    });
  });
});

describe('GET /api/auth/me', () => {
  it('returns the user without the password hash', async () => {
    const user = newUser();
    const host = agent();
    await host.post('/api/auth/register').send(user);
    const res = await host.get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: expect.any(String) as string, email: user.email, name: 'Ana' });
  });

  it('is 401 without cookies and for a deleted user', async () => {
    const anonymous = await agent().get('/api/auth/me');
    expect(anonymous.status).toBe(401);
    expect(anonymous.body).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });

    const user = newUser();
    const host = agent();
    await host.post('/api/auth/register').send(user);
    await UserModel.deleteOne({ email: user.email });
    await host.get('/api/auth/me').expect(401);
  });
});

describe('POST /api/auth/login', () => {
  it('logs in with the right password', async () => {
    const user = newUser();
    await agent().post('/api/auth/register').send(user);
    const host = agent();
    await host.post('/api/auth/login').send(user).expect(200);
    await host.get('/api/auth/me').expect(200);
  });

  it('does not reveal whether the email exists', async () => {
    const user = newUser();
    await agent().post('/api/auth/register').send(user);
    const wrong = await agent()
      .post('/api/auth/login')
      .send({ ...user, password: 'nope nope' });
    const unknown = await agent().post('/api/auth/login').send(newUser());
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
    expect(wrong.body).toMatchObject({ message: 'Wrong email or password' });
  });
});

describe('POST /api/auth/refresh and /logout', () => {
  it('rotates the refresh cookie and keeps the host logged in', async () => {
    const host = agent();
    const registered = await host.post('/api/auth/register').send(newUser());
    const refreshed = await host.post('/api/auth/refresh');
    expect(refreshed.status).toBe(204);
    expect(cookie(refreshed, 'refresh')).not.toBe('');
    expect(pair(cookie(refreshed, 'refresh'))).not.toBe(pair(cookie(registered, 'refresh')));
    await host.get('/api/auth/me').expect(200);
  });

  it('revokes the session on logout', async () => {
    const host = agent();
    const registered = await host.post('/api/auth/register').send(newUser());
    const res = await host.post('/api/auth/logout');
    expect(res.status).toBe(204);
    await host.get('/api/auth/me').expect(401);

    const replay = await agent()
      .post('/api/auth/refresh')
      .set('Cookie', pair(cookie(registered, 'refresh')));
    expect(replay.status).toBe(401);
    expect(cookie(replay, 'access')).toMatch(/^access=; Path=\/; Expires=Thu, 01 Jan 1970/);
    expect(cookie(replay, 'refresh')).toMatch(/^refresh=; Path=\/api\/auth; Expires=Thu, 01 Jan/);
  });

  it('accepts a logout without a session, and refuses such a refresh', async () => {
    await agent().post('/api/auth/logout').expect(204);
    await agent().post('/api/auth/refresh').expect(401);
  });
});

describe('request guards', () => {
  const login = (headers: Record<string, string>) =>
    request(app)
      .post('/api/auth/login')
      .set({ 'X-Forwarded-For': randomIp(), ...headers });

  it.each([{ Origin: 'https://evil.test' }, { Origin: 'null' }, {}])(
    'refuses a write from %j',
    async (headers) => {
      const res = await login(headers as Record<string, string>).send(newUser());
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    },
  );

  it('does not require an Origin to read', async () => {
    await request(app).get('/api/auth/me').expect(401);
  });

  it.each([
    ['text/plain', '{}', 415],
    ['application/json', '{bad', 400],
    ['application/json', JSON.stringify({ email: 'x'.repeat(600_000) }), 413],
  ])('answers %s bodies with a JSON error (%#)', async (type, body, status) => {
    const res = await login({ Origin: TEST_ORIGIN, 'Content-Type': type }).send(body);
    expect(res.status).toBe(status);
    expect(res.body).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
  });
});
