import { jwtVerify, SignJWT } from 'jose';
import type { Config } from '../config.js';

const ALGORITHM = 'HS256';
const keyOf = (config: Config) => new TextEncoder().encode(config.jwtAccessSecret);

export function signAccessToken(userId: string, config: Config): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT()
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject(userId)
    .setIssuedAt(now)
    .setExpirationTime(now + config.accessTokenTtlSec)
    .sign(keyOf(config));
}

/** The user id, or null when the token is expired, forged or malformed. */
export async function verifyAccessToken(token: string, config: Config): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, keyOf(config), {
      algorithms: [ALGORITHM],
      requiredClaims: ['sub', 'exp'],
    });
    return payload.sub ?? null;
  } catch {
    return null;
  }
}
