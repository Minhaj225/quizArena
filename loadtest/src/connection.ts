import { PROTOCOL_VERSION, type Ack } from '@quizarena/shared';
import { io } from 'socket.io-client';

const ACK_TIMEOUT_MS = 5000;
const GIVE_UP_MS = 30_000;
const RETRY_MS = 500;

export type Send = (event: string, payload: object) => Promise<Ack<unknown>>;
export type Connection = ReturnType<typeof openConnection>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A connection with the habits of the web app: it reconnects at the same pace, takes back its
 * place, and repeats a request with the same payload when the ack does not come.
 */
export function openConnection(opts: {
  url: string;
  bypass?: string;
  cookie?: string;
  /** Runs on every connection, before any other request. Rejects to be tried again. */
  restore: (send: Send) => Promise<void>;
}) {
  const socket = io(opts.url, {
    transports: ['websocket'],
    auth: { v: PROTOCOL_VERSION, ...(opts.bypass ? { bypass: opts.bypass } : {}) },
    ...(opts.cookie ? { extraHeaders: { cookie: opts.cookie } } : {}),
    forceNew: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 3000,
  });
  let disconnects = 0;
  let closed = false;
  let ready = false;
  let refusal: string | null = null;

  const send: Send = (event, payload) =>
    socket.timeout(ACK_TIMEOUT_MS).emitWithAck(event, payload) as Promise<Ack<unknown>>;

  socket.on('connect', () => {
    const { id } = socket;
    const current = () => socket.connected && socket.id === id;
    void (async () => {
      while (current()) {
        try {
          await opts.restore(send);
          if (current()) ready = true;
          return;
        } catch {
          await sleep(RETRY_MS);
        }
      }
    })();
  });
  socket.on('disconnect', () => {
    ready = false;
    if (!closed) disconnects += 1;
  });
  socket.on('connect_error', (err) => {
    // The server said no. For other errors socket.io keeps trying.
    if (!socket.active) refusal = err.message;
  });

  return {
    socket,
    disconnects: () => disconnects,
    refusal: () => refusal,
    close() {
      closed = true;
      socket.disconnect();
    },
    /** Rejects when no ack came for 30 seconds, over any number of connections. */
    async ask(
      event: string,
      payload: object,
    ): Promise<{ ack: Ack<unknown>; interrupted: boolean }> {
      const before = disconnects;
      const down = !ready;
      const until = Date.now() + GIVE_UP_MS;
      while (Date.now() < until && !closed && !refusal) {
        if (!ready) {
          await sleep(10);
          continue;
        }
        try {
          const ack = await send(event, payload);
          return { ack, interrupted: down || disconnects > before };
        } catch {
          // No ack in time, or the connection broke. The server recognises a repeated request.
        }
      }
      throw new Error(refusal ?? `no answer to ${event}`);
    },
  };
}

/** The data of a positive ack. */
export async function get<T>(connection: Connection, event: string, payload: object): Promise<T> {
  const { ack } = await connection.ask(event, payload);
  if (!ack.ok) throw new Error(`${event}: ${ack.code} (${ack.message})`);
  return ack.data as T;
}
