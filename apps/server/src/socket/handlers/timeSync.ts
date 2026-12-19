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
  socket.on('time:sync', (payload: unknown, ack: unknown) => {
    if (typeof ack !== 'function') return;
    const reply = ack as (res: Ack<TimeSyncResponse>) => void;
    if (!TimeSyncRequestSchema.safeParse(payload).success) {
      reply({ ok: false, code: ErrorCode.BAD_REQUEST, message: 'Expected { t0: number }' });
      return;
    }
    reply({ ok: true, data: { serverNow: deps.now(), instance: deps.instanceId } });
  });
}
