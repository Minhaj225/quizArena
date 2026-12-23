import { TimeSyncRequestSchema, type TimeSyncResponse } from '@quizarena/shared';
import type { Socket } from 'socket.io';
import type { Logger } from '../../logger.js';
import { on } from '../on.js';

export function registerTimeSync(
  socket: Socket,
  deps: { instanceId: string; now: () => number; logger: Logger },
): void {
  on(socket, 'time:sync', TimeSyncRequestSchema, deps.logger, (): TimeSyncResponse => ({
    serverNow: deps.now(),
    instance: deps.instanceId,
  }));
}
