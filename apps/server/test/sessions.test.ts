import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import { revokeSession, rotateSession, startSession } from '../src/auth/sessions.js';
import { RefreshTokenModel } from '../src/models/refreshToken.js';
import { useTestDb } from './helpers/testDb.js';

useTestDb('sessions');

const TTL = 3600;
const t0 = new Date();
const after = (seconds: number) => new Date(t0.getTime() + seconds * 1000);
const newUserId = () => new mongoose.Types.ObjectId().toString();

async function mustRotate(token: string, now: Date) {
  const result = await rotateSession(token, TTL, now);
  if (!result) throw new Error('expected the session to rotate');
  return result;
}

describe('refresh sessions', () => {
  it('stores only a hash of the token', async () => {
    const userId = newUserId();
    const token = await startSession(userId, TTL, t0);
    const stored = await RefreshTokenModel.find({ userId }).lean();
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  it('replaces the token on every rotation', async () => {
    const userId = newUserId();
    const first = await startSession(userId, TTL, t0);
    const second = await mustRotate(first, after(60));
    expect(second.userId).toBe(userId);
    expect(second.token).not.toBe(first);
    const third = await mustRotate(second.token, after(120));
    expect(third.token).not.toBe(second.token);
  });

  it('revokes the whole family when a token is reused after the grace window', async () => {
    const first = await startSession(newUserId(), TTL, t0);
    const second = await mustRotate(first, t0);
    expect(await rotateSession(first, TTL, after(11))).toBeNull();
    expect(await rotateSession(second.token, TTL, after(12))).toBeNull();
  });

  it('leaves other sessions of the user alone when one family is revoked', async () => {
    const userId = newUserId();
    const first = await startSession(userId, TTL, t0);
    const otherDevice = await startSession(userId, TTL, t0);
    await mustRotate(first, t0);
    expect(await rotateSession(first, TTL, after(11))).toBeNull();
    await mustRotate(otherDevice, after(12));
  });

  it('allows reuse within the grace window, as when two tabs refresh', async () => {
    const first = await startSession(newUserId(), TTL, t0);
    const tabA = await mustRotate(first, t0);
    const tabB = await mustRotate(first, after(9));
    await mustRotate(tabA.token, after(20));
    await mustRotate(tabB.token, after(20));
  });

  it('allows two simultaneous rotations of one token', async () => {
    for (let i = 0; i < 20; i += 1) {
      const token = await startSession(newUserId(), TTL, t0);
      const [a, b] = await Promise.all([mustRotate(token, t0), mustRotate(token, t0)]);
      await mustRotate(a.token, after(20));
      await mustRotate(b.token, after(20));
    }
  });

  it('ends the session on logout, including a token still inside its grace window', async () => {
    const first = await startSession(newUserId(), TTL, t0);
    const second = await mustRotate(first, t0);
    await revokeSession(second.token);
    expect(await rotateSession(second.token, TTL, after(1))).toBeNull();
    expect(await rotateSession(first, TTL, after(1))).toBeNull();
  });

  it('rejects expired and unknown tokens', async () => {
    const token = await startSession(newUserId(), TTL, t0);
    expect(await rotateSession(token, TTL, after(TTL + 1))).toBeNull();
    expect(await rotateSession('unknown', TTL, t0)).toBeNull();
    await expect(revokeSession('unknown')).resolves.toBeUndefined();
  });
});
