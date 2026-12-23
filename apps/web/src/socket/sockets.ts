import { ErrorCode, type Ack, type TimeSyncResponse } from '@quizarena/shared';
import type { Middleware, UnknownAction } from '@reduxjs/toolkit';
import { gameActions } from '../game/gameSlice';
import { connectionActions } from '../store/connectionSlice';
import type { GameSocket, Namespace } from './client';

const QUICK_SYNCS = 5;
const SYNC_TIMEOUT_MS = 3000;
const RESTORE_TIMEOUT_MS = 3000;
const RESTORE_TRIES = 3;
const REQUEST_TIMEOUT_MS = 5000;
const REQUEST_TRIES = 3;
const LOGIN_RETRY_MS = 2000;
const RETRY_MS = 500;
const MAX_RETRY_MS = 15_000;

/** One attempt; rejects when no ack arrives in time. */
export type Send = (event: string, payload: object) => Promise<Ack<unknown>>;

/** What has to be taken back on every new connection: a player's seat, or a host's game. */
export type Session = {
  /** Rejects to be tried again. */
  restore: (send: Send) => Promise<void>;
  onKicked?: () => void;
};

export type Sockets = {
  middleware: Middleware;
  setSession: (session: Session | null) => void;
  /** Sends once the connection is ready, and repeats the same payload when the ack is lost. */
  request: (event: string, payload: object) => Promise<Ack<unknown>>;
  /** Asks for the current state, as after a reconnect. */
  refresh: () => Promise<void>;
};

const EVENTS = {
  'lobby:update': gameActions.lobbyUpdated,
  'question:show': gameActions.questionShown,
  'question:progress': gameActions.progressed,
  'question:reveal': gameActions.questionRevealed,
  'leaderboard:update': gameActions.leaderboardUpdated,
  'player:result': gameActions.resultReceived,
  'game:ended': gameActions.gameEnded,
} as unknown as Record<string, (payload: unknown) => UnknownAction>;

/** Owns the one connection of this tab: to /play or to /host. */
export function createSockets(
  create: (ns: Namespace, url: string) => GameSocket,
  opts: {
    url: string;
    syncEveryMs: number;
    /** Called when the server refuses the host's login, which may just have expired. */
    renewLogin: () => Promise<'RENEWED' | 'LOGGED_OUT' | 'UNREACHABLE'>;
  },
): Sockets {
  let dispatch: (action: UnknownAction) => unknown = () => {};
  let socket: GameSocket | undefined;
  let namespace: Namespace | undefined;
  let session: Session | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  /** Goes up with every connect and disconnect, so that work for an old connection stops. */
  let connection = 0;
  let ready = false;
  /** Goes up when the page leaves a game, so that its requests do not end up in the next one. */
  let visit = 0;
  let waiting: { resolve: () => void; reject: (reason: Error) => void }[] = [];
  /** Failed attempts to restore the session since the last success. */
  let failures = 0;
  let mayRenewLogin = true;

  // socket.io types a timeout emit as `any` for server acks without an error argument.
  const send = (current: GameSocket, ms: number, event: string, payload: object) =>
    current.timeout(ms).emitWithAck(event, payload) as Promise<Ack<unknown>>;

  async function sync(current: GameSocket, forConnection: number): Promise<void> {
    if (!current.connected || forConnection !== connection) return;
    const t0 = Date.now();
    try {
      const res = (await send(current, SYNC_TIMEOUT_MS, 'time:sync', {
        t0,
      })) as Ack<TimeSyncResponse>;
      if (!res.ok || forConnection !== connection) return;
      const { serverNow, instance } = res.data;
      const sample = { t0, serverNow, t1: Date.now() };
      dispatch(connectionActions.syncSampled({ sample, instance }));
    } catch {
      // Timed out: skip this sample, the next tick tries again.
    }
  }

  async function startSyncing(current: GameSocket): Promise<void> {
    const forConnection = connection;
    timer = setInterval(() => void sync(current, forConnection), opts.syncEveryMs);
    for (let i = 0; i < QUICK_SYNCS; i += 1) await sync(current, forConnection);
  }

  function stop(): void {
    connection += 1;
    ready = false;
    clearInterval(timer);
  }

  function markReady(): void {
    ready = true;
    waiting.splice(0).forEach(({ resolve }) => resolve());
  }

  function replaceConnection(current: GameSocket): void {
    current.disconnect();
    dispatch(connectionActions.reconnecting());
    current.connect();
  }

  async function restore(current: GameSocket, tries = RESTORE_TRIES): Promise<void> {
    const forConnection = connection;
    const stale = () => forConnection !== connection || current !== socket;
    for (let i = 0; i < tries; i += 1) {
      const startedAt = Date.now();
      try {
        await session?.restore((event, payload) =>
          send(current, RESTORE_TIMEOUT_MS, event, payload),
        );
        if (stale()) return;
        failures = 0;
        markReady();
        return;
      } catch {
        // A server in trouble must not be asked again at once, nor by a whole classroom together.
        const pause = Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** failures) * (0.5 + Math.random() / 2);
        failures += 1;
        const left = pause - (Date.now() - startedAt);
        if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
        if (stale()) return;
      }
    }
    // It looks connected but nothing comes back.
    replaceConnection(current);
  }

  async function handleRefusedLogin(current: GameSocket): Promise<void> {
    if (!mayRenewLogin) {
      dispatch(connectionActions.failed(ErrorCode.UNAUTHORIZED));
      return;
    }
    mayRenewLogin = false;
    dispatch(connectionActions.reconnecting());
    const outcome = await opts.renewLogin();
    if (current !== socket) return;
    if (outcome === 'RENEWED') current.connect();
    if (outcome !== 'UNREACHABLE') return;
    mayRenewLogin = true;
    setTimeout(() => {
      if (current === socket) current.connect();
    }, LOGIN_RETRY_MS);
  }

  function open(ns: Namespace): GameSocket {
    const created = create(ns, opts.url);
    mayRenewLogin = true;
    failures = 0;
    created.on('connect', () => {
      stop();
      mayRenewLogin = true;
      dispatch(connectionActions.connected());
      void restore(created);
      void startSyncing(created);
    });
    created.on('disconnect', (reason) => {
      stop();
      dispatch(connectionActions.disconnected(reason));
    });
    created.on('connect_error', (err) => {
      if (err.message === ErrorCode.UNAUTHORIZED) {
        void handleRefusedLogin(created);
      } else if (err.message === ErrorCode.PROTOCOL_MISMATCH || !created.active) {
        dispatch(connectionActions.failed(err.message));
      } else {
        dispatch(connectionActions.reconnecting());
      }
    });
    created.io.on('reconnect_attempt', () => dispatch(connectionActions.reconnecting()));
    for (const [event, toAction] of Object.entries(EVENTS)) {
      created.on(event, (payload: unknown) => dispatch(toAction(payload)));
    }
    created.on('player:kicked', () => session?.onKicked?.());
    return created;
  }

  function close(): void {
    const old = socket;
    visit += 1;
    waiting.splice(0).forEach(({ reject }) => reject(new Error('left')));
    socket = undefined;
    namespace = undefined;
    old?.disconnect();
    old?.removeAllListeners();
    old?.io.removeAllListeners();
    stop();
  }

  // A sleeping phone misses events, and may not notice for a while that its connection is dead.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && socket?.connected && session) {
      void restore(socket, 1);
    }
  });

  function whenReady(ms: number): Promise<void> {
    if (ready) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: () => {
          clearTimeout(giveUp);
          resolve();
        },
        reject: (reason: Error) => {
          clearTimeout(giveUp);
          reject(reason);
        },
      };
      const giveUp = setTimeout(() => {
        waiting = waiting.filter((other) => other !== waiter);
        reject(new Error('not connected'));
      }, ms);
      waiting.push(waiter);
    });
  }

  return {
    setSession(next) {
      session = next;
    },

    async request(event, payload) {
      const forVisit = visit;
      for (let i = 0; i < REQUEST_TRIES && visit === forVisit; i += 1) {
        try {
          await whenReady(REQUEST_TIMEOUT_MS);
          if (!socket || visit !== forVisit) break;
          const ack = await send(socket, REQUEST_TIMEOUT_MS, event, payload);
          if (visit === forVisit) return ack;
        } catch {
          // No connection, or the ack was lost. The server recognises a repeated request.
        }
      }
      const message = "Can't reach the server. Check your connection.";
      return { ok: false, code: ErrorCode.INTERNAL, message };
    },

    async refresh() {
      if (socket?.connected) await restore(socket, 1);
    },

    middleware: (api) => {
      dispatch = (action) => api.dispatch(action);
      return (next) => (action) => {
        const result = next(action);
        if (connectionActions.connectRequested.match(action)) {
          if (namespace !== action.payload) close();
          namespace = action.payload;
          socket ??= open(namespace);
          if (socket.connected) void restore(socket);
          else socket.connect();
        }
        if (connectionActions.disconnectRequested.match(action)) close();
        return result;
      };
    },
  };
}
