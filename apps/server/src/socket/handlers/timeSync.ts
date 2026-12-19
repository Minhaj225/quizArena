import {
  ErrorCode,
  TimeSyncRequestSchema,
  type Ack,
  type TimeSyncResponse,
} from '@quizarena/shared';
import type { Socket } from 'socket.io';

export function registerTimeSync(
  socket: Socket,
  deps: { instanceId: string; now: () => number },
): void {
  // socket.io passes the ack as the last argument, wherever that is, so find it by position.
  socket.on('time:sync', (...args: unknown[]) => {
    const ack = args.at(-1);
    if (typeof ack !== 'function') return;
    const reply = ack as (res: Ack<TimeSyncResponse>) => void;
    if (args.length !== 2 || !TimeSyncRequestSchema.safeParse(args[0]).success) {
      reply({ ok: false, code: ErrorCode.BAD_REQUEST, message: 'Expected { t0: number }' });
      return;
    }
    reply({ ok: true, data: { serverNow: deps.now(), instance: deps.instanceId } });
  });
}
