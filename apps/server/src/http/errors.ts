import { ErrorCode } from '@quizarena/shared';
import type { Request } from 'express';
import type { z } from 'zod';

/** An error the client may see. Anything else becomes a 500 without details. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    /** Extra fields for the response body. */
    readonly extra: object = {},
  ) {
    super(message);
  }
}

export const notFound = (what: string) =>
  new HttpError(404, ErrorCode.NOT_FOUND, `${what} not found`);

/** Validates the JSON body, or throws a 400 that names the first invalid field. */
export function parseBody<T>(schema: z.ZodType<T>, req: Request): T {
  const result = schema.safeParse(req.body);
  if (result.success) return result.data;
  const [issue] = result.error.issues;
  throw new HttpError(400, ErrorCode.BAD_REQUEST, issue?.message ?? 'Invalid request', {
    field: issue?.path.join('.') ?? '',
  });
}

const BODY_ERRORS: Record<number, string> = {
  400: 'The request body is not valid JSON',
  413: 'The request body is too large',
};

/** Recognises our own errors and those Express raises while reading a body. */
export function toHttpError(err: unknown): HttpError | null {
  if (err instanceof HttpError) return err;
  if (!(err instanceof Error) || !('status' in err) || typeof err.status !== 'number') return null;
  if (err.status < 400 || err.status >= 500) return null;
  const message = BODY_ERRORS[err.status] ?? 'Invalid request';
  return new HttpError(err.status, ErrorCode.BAD_REQUEST, message);
}
