import { ErrorCode } from '@quizarena/shared';
import type { RequestHandler } from 'express';
import { HttpError } from '../errors.js';

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];

/**
 * Writes are accepted only from the web app's own origin. With SameSite=None cookies (PLAN.md D10,
 * interim setup) this is the only CSRF protection. Browsers send Origin with every write, so a
 * missing one is refused as well.
 */
export function csrfGuard(origins: string[]): RequestHandler {
  return (req, _res, next) => {
    const { origin } = req.headers;
    if (!SAFE_METHODS.includes(req.method) && !(origin && origins.includes(origin))) {
      throw new HttpError(403, ErrorCode.FORBIDDEN, 'Request from an unknown origin');
    }
    next();
  };
}

/** HTML forms cannot send JSON, so this closes that route too. Requests without a body pass. */
export const jsonOnly: RequestHandler = (req, _res, next) => {
  // Browsers send Content-Length: 0 with an empty POST, which req.is() takes for a body.
  const empty = req.headers['content-length'] === '0';
  if (!empty && req.is('application/json') === false) {
    throw new HttpError(415, ErrorCode.BAD_REQUEST, 'The request body must be JSON');
  }
  next();
};
