import { createHash, randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import { RefreshTokenModel } from '../models/refreshToken.js';

/**
 * How long a rotated token may be used again. Two tabs that refresh together, or a page reloaded
 * during a refresh, present the old token twice; that must not look like theft (PLAN.md D9).
 */
export const REFRESH_GRACE_MS = 10_000;

const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');

async function issue(
  owner: { userId: Types.ObjectId | string; familyId: Types.ObjectId },
  ttlSec: number,
  now: Date,
) {
  const token = randomBytes(32).toString('base64url');
  const { _id } = await RefreshTokenModel.create({
    ...owner,
    tokenHash: hashOf(token),
    expiresAt: new Date(now.getTime() + ttlSec * 1000),
  });
  return { _id, token };
}

async function revokeFamily(familyId: Types.ObjectId, now: Date): Promise<void> {
  await RefreshTokenModel.updateMany({ familyId, revokedAt: null }, { revokedAt: now });
}

/** Starts a new token family, i.e. one login on one device. Returns the raw token. */
export async function startSession(
  userId: string,
  ttlSec: number,
  now = new Date(),
): Promise<string> {
  return (await issue({ userId, familyId: new Types.ObjectId() }, ttlSec, now)).token;
}

/** Exchanges a refresh token for a new one. Null means the host has to log in again. */
export async function rotateSession(
  token: string,
  ttlSec: number,
  now = new Date(),
): Promise<{ userId: string; token: string } | null> {
  const current = await RefreshTokenModel.findOne({ tokenHash: hashOf(token) }).lean();
  if (!current || current.expiresAt <= now) return null;
  const { _id, userId, familyId } = current;

  // Insert before revoking: a simultaneous request checks whether the family is still alive, and
  // between the two writes it must not look dead.
  const next = await issue({ userId, familyId }, ttlSec, now);
  const success = { userId: userId.toString(), token: next.token };
  const rotated = await RefreshTokenModel.findOneAndUpdate(
    { _id, revokedAt: null },
    { revokedAt: now, replacedBy: next._id },
  );
  if (rotated) return success;

  const used = await RefreshTokenModel.findById(_id).lean();
  const wasRotated = Boolean(used?.replacedBy);
  if (
    wasRotated &&
    used?.revokedAt &&
    now.getTime() - used.revokedAt.getTime() < REFRESH_GRACE_MS
  ) {
    const alive = await RefreshTokenModel.exists({
      familyId,
      revokedAt: null,
      _id: { $ne: next._id },
    });
    if (alive) return success;
  }
  await RefreshTokenModel.deleteOne({ _id: next._id });
  // A token used again long after it was replaced has probably been stolen.
  if (wasRotated) await revokeFamily(familyId, now);
  return null;
}

/** Logs this device out. An unknown token is ignored. */
export async function revokeSession(token: string): Promise<void> {
  const current = await RefreshTokenModel.findOne({ tokenHash: hashOf(token) }).lean();
  if (current) await revokeFamily(current.familyId, new Date());
}
