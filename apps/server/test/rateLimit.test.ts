import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createRedis } from '../src/infra/redis.js';
import { newUser, randomIp, testApi } from './helpers/testApi.js';
import { useTestDb } from './helpers/testDb.js';

useTestDb('rate-limit');
const { agent } = testApi();
const redisDown = testApi({
  redis: createRedis('redis://127.0.0.1:1', undefined, pino({ level: 'silent' })),
});

type Agent = ReturnType<typeof agent>;
async function logins(host: Agent, user: object, times: number): Promise<number[]> {
  const statuses: number[] = [];
  for (let i = 0; i < times; i += 1) {
    statuses.push((await host.post('/api/auth/login').send(user)).status);
  }
  return statuses;
}

describe('login rate limit', () => {
  it('allows five attempts a minute per IP and email', async () => {
    const host = agent();
    const user = newUser();
    expect(await logins(host, user, 5)).toEqual([401, 401, 401, 401, 401]);
    const res = await host.post('/api/auth/login').send(user);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    // Another email from the same address, e.g. a classroom behind one NAT.
    expect(await logins(host, newUser(), 1)).toEqual([401]);
  });

  it('starts over after a successful login', async () => {
    const user = newUser();
    const host = agent();
    await host.post('/api/auth/register').send(user);
    const wrong = { ...user, password: 'wrong wrong' };
    expect(await logins(host, wrong, 4)).toEqual([401, 401, 401, 401]);
    expect(await logins(host, user, 1)).toEqual([200]);
    expect(await logins(host, wrong, 5)).toEqual([401, 401, 401, 401, 401]);
  });

  it('allows 60 attempts a minute per IP over all emails', async () => {
    const ip = randomIp();
    const statuses = await Promise.all(
      Array.from({ length: 61 }, () => logins(agent(ip), newUser(), 1)),
    );
    expect(statuses.flat().filter((s) => s === 401)).toHaveLength(60);
    expect(statuses.flat().filter((s) => s === 429)).toHaveLength(1);
  });

  it('allows 20 registrations an hour per IP', async () => {
    const ip = randomIp();
    const statuses = await Promise.all(
      Array.from({ length: 21 }, async () => {
        return (await agent(ip).post('/api/auth/register').send(newUser())).status;
      }),
    );
    expect(statuses.filter((s) => s === 201)).toHaveLength(20);
    expect(statuses.filter((s) => s === 429)).toHaveLength(1);
  });

  it('lets a host log in while Redis is down', async () => {
    const user = newUser();
    const host = redisDown.agent();
    await host.post('/api/auth/register').send(user).expect(201);
    const wrong = { ...user, password: 'wrong wrong' };
    expect(await logins(host, wrong, 4)).toEqual([401, 401, 401, 401]);
    expect(await logins(host, user, 1)).toEqual([200]);
    // The successful login starts the count again here too.
    expect(await logins(host, wrong, 5)).toEqual([401, 401, 401, 401, 401]);
  });

  it('still answers and still limits while Redis is down', async () => {
    const host = redisDown.agent();
    expect(await logins(host, newUser(), 1)).toEqual([401]);
    expect(await logins(host, { ...newUser() }, 6).then((all) => all.at(-1))).toBe(429);
  });
});
