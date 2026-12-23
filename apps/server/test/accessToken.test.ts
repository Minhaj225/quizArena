import { UnsecuredJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { signAccessToken, verifyAccessToken } from '../src/auth/accessToken.js';
import { testConfig } from './helpers/testConfig.js';

const config = testConfig();

describe('access tokens', () => {
  it('round-trips the user id', async () => {
    const token = await signAccessToken('user-1', config);
    expect(await verifyAccessToken(token, config)).toBe('user-1');
  });

  it('rejects an expired token', async () => {
    const token = await signAccessToken('user-1', { ...config, accessTokenTtlSec: -1 });
    expect(await verifyAccessToken(token, config)).toBeNull();
  });

  it('rejects a token signed with another secret', async () => {
    const other = testConfig({ JWT_ACCESS_SECRET: 'y'.repeat(32) });
    expect(await verifyAccessToken(await signAccessToken('user-1', other), config)).toBeNull();
  });

  it('rejects a changed payload, an unsigned token and garbage', async () => {
    const [header, , signature] = (await signAccessToken('user-1', config)).split('.');
    const payload = Buffer.from(JSON.stringify({ sub: 'user-2', exp: 9_999_999_999 }));
    const changed = `${header}.${payload.toString('base64url')}.${signature}`;
    const unsigned = new UnsecuredJWT({}).setSubject('user-1').setExpirationTime('1h').encode();
    for (const token of [changed, unsigned, 'garbage', '']) {
      expect(await verifyAccessToken(token, config)).toBeNull();
    }
  });
});
