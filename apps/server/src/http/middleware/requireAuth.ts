import { ErrorCode } from '@quizarena/shared';
import type { RequestHandler, Response } from 'express';
import { authenticate } from '../../auth/accessToken.js';
import type { Config } from '../../config.js';
import { HttpError } from '../errors.js';

export const unauthorized = (message = 'Please log in') =>
  new HttpError(401, ErrorCode.UNAUTHORIZED, message);

export function requireAuth(config: Config): RequestHandler {
  return async (req, res, next) => {
    const userId = await authenticate(req.headers.cookie, config);
    if (!userId) throw unauthorized();
    res.locals.userId = userId;
    next();
  };
}

/** Only behind requireAuth(). */
export function userIdOf(res: Response): string {
  return res.locals.userId as string;
}
