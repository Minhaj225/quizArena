import { ErrorCode, type Ack } from '@quizarena/shared';
import type { Socket } from 'socket.io';
import type { z } from 'zod';
import { GameError } from '../game/gameService.js';
import type { Logger } from '../logger.js';

/** Handles one client event: validates the payload, and turns the outcome into an ack. */
export function on<T>(
  socket: Socket,
  event: string,
  schema: z.ZodType<T>,
  logger: Logger,
  handler: (payload: T) => object | void | Promise<object | void>,
  /** Is told every outcome, also of payloads that never reach the handler. */
  onAck?: (ack: Ack<object>) => void,
): void {
  async function answer(args: unknown[]): Promise<Ack<object>> {
    const payload = schema.safeParse(args[0]);
    // One payload and the ack, nothing else.
    if (args.length !== 2 || !payload.success) {
      return { ok: false, code: ErrorCode.BAD_REQUEST, message: `Invalid ${event}` };
    }
    const startedAt = Date.now();
    const log = { event, ...(socket.data as object) };
    try {
      const data = (await handler(payload.data)) ?? {};
      logger.debug({ ...log, ms: Date.now() - startedAt }, 'socket event');
      return { ok: true, data };
    } catch (err) {
      if (err instanceof GameError) {
        logger.debug({ ...log, code: err.code }, 'socket event refused');
        return { ok: false, code: err.code, message: err.message };
      }
      logger.error({ ...log, err }, 'socket event failed');
      return { ok: false, code: ErrorCode.INTERNAL, message: 'Something went wrong. Try again.' };
    }
  }

  // socket.io passes the ack as the last argument, wherever that is, so find it by position.
  socket.on(event, (...args: unknown[]) => {
    const ack = args.at(-1);
    if (typeof ack !== 'function') return;
    void answer(args).then((res) => {
      onAck?.(res);
      (ack as (r: unknown) => void)(res);
    });
  });
}
