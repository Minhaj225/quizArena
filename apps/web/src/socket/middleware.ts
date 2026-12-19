import { ErrorCode, type Ack, type TimeSyncResponse } from '@quizarena/shared';
import type { Middleware } from '@reduxjs/toolkit';
import { connectionActions } from '../store/connectionSlice';
import type { PlaySocket } from './client';

const QUICK_SYNCS = 5;
const SYNC_TIMEOUT_MS = 3000;

export function socketMiddleware(
  create: (url: string) => PlaySocket,
  opts: { url: string; syncEveryMs: number },
): Middleware {
  return (api) => {
    const { dispatch } = api;
    let socket: PlaySocket | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let connection = 0; // bumped on connect and disconnect, so old sync loops stop

    async function sync(current: PlaySocket, forConnection: number): Promise<void> {
      if (!current.connected || forConnection !== connection) return;
      const t0 = Date.now();
      try {
        // socket.io types a timeout emit as `any` for server acks without an error argument.
        const res = (await current
          .timeout(SYNC_TIMEOUT_MS)
          .emitWithAck('time:sync', { t0 })) as Ack<TimeSyncResponse>;
        if (!res.ok || forConnection !== connection) return;
        const { serverNow, instance } = res.data;
        const sample = { t0, serverNow, t1: Date.now() };
        dispatch(connectionActions.syncSampled({ sample, instance }));
      } catch {
        // Timed out: skip this sample, the next tick tries again.
      }
    }

    function stopSyncing(): void {
      connection += 1;
      clearInterval(timer);
    }

    async function startSyncing(current: PlaySocket): Promise<void> {
      stopSyncing();
      const forConnection = connection;
      timer = setInterval(() => void sync(current, forConnection), opts.syncEveryMs);
      for (let i = 0; i < QUICK_SYNCS; i += 1) await sync(current, forConnection);
    }

    function open(): PlaySocket {
      const created = create(opts.url);
      created.on('connect', () => {
        dispatch(connectionActions.connected());
        void startSyncing(created);
      });
      created.on('disconnect', (reason) => {
        stopSyncing();
        dispatch(connectionActions.disconnected(reason));
      });
      created.on('connect_error', (err) => {
        if (err.message === ErrorCode.PROTOCOL_MISMATCH || !created.active) {
          dispatch(connectionActions.failed(err.message));
        } else {
          dispatch(connectionActions.reconnecting());
        }
      });
      created.io.on('reconnect_attempt', () => dispatch(connectionActions.reconnecting()));
      return created;
    }

    return (next) => (action) => {
      const result = next(action);
      if (connectionActions.connectRequested.match(action)) {
        socket ??= open();
        socket.connect();
      }
      return result;
    };
  };
}
