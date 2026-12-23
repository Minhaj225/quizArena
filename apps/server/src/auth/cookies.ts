import { parseCookie } from 'cookie';
import type { CookieOptions, Response } from 'express';
import type { Config } from '../config.js';

export const ACCESS_COOKIE = 'access';
export const REFRESH_COOKIE = 'refresh';

export function readCookie(header: string | undefined, name: string): string | undefined {
  return header ? parseCookie(header)[name] : undefined;
}

// No Domain attribute: the cookies stay on the API host (PLAN.md D10).
function optionsFor(name: string, config: Config): CookieOptions {
  return {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: config.cookieSameSite,
    path: name === REFRESH_COOKIE ? '/api/auth' : '/',
  };
}

export function setAuthCookies(
  res: Response,
  tokens: { access: string; refresh: string },
  config: Config,
): void {
  res.cookie(ACCESS_COOKIE, tokens.access, {
    ...optionsFor(ACCESS_COOKIE, config),
    maxAge: config.accessTokenTtlSec * 1000,
  });
  res.cookie(REFRESH_COOKIE, tokens.refresh, {
    ...optionsFor(REFRESH_COOKIE, config),
    maxAge: config.refreshTokenTtlSec * 1000,
  });
}

export function clearAuthCookies(res: Response, config: Config): void {
  for (const name of [ACCESS_COOKIE, REFRESH_COOKIE]) {
    res.clearCookie(name, optionsFor(name, config));
  }
}
