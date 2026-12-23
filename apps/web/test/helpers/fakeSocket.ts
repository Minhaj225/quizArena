import type { Ack } from '@quizarena/shared';
import { EventEmitter } from 'node:events';
import { vi } from 'vitest';
import type { GameSocket, Namespace } from '../../src/socket/client';

type Reply = Ack<unknown> | Promise<Ack<unknown>> | 'lost';
export type Replies = Record<string, (payload: never) => Reply>;

export const ok = (data: unknown = {}): Ack<unknown> => ({ ok: true, data });
export const refuse = (code: string, message = code): Ack<unknown> =>
  ({ ok: false, code, message }) as Ack<unknown>;

/** Stands in for a socket.io client. Change `replies` during a test to change the server. */
export class FakeSocket extends EventEmitter {
  connected = false;
  active = true;
  io = new EventEmitter();
  /** What was sent, except time:sync. */
  sent: { event: string; payload: unknown }[] = [];
  /** Connects by itself when asked to, like a server that is up. */
  autoOpen = false;

  constructor(public replies: Replies = {}) {
    super();
  }

  connect = vi.fn(() => {
    if (this.autoOpen && !this.connected) {
      queueMicrotask(() => {
        if (this.autoOpen) this.open();
      });
    }
    return this;
  });
  disconnect = vi.fn(() => {
    if (this.connected) this.drop('io client disconnect');
    return this;
  });
  emitWithAck = vi.fn(async (event: string, payload: unknown): Promise<unknown> => {
    if (event === 'time:sync' && !this.replies[event]) {
      return ok({ serverNow: Date.now(), instance: 'server-1' });
    }
    if (event !== 'time:sync') this.sent.push({ event, payload });
    const reply = (await this.replies[event]?.(payload as never)) ?? 'lost';
    if (reply === 'lost') return new Promise(() => {});
    return reply;
  });
  timeout = vi.fn((ms: number) => ({
    emitWithAck: (event: string, payload: unknown) => {
      let timer: ReturnType<typeof setTimeout>;
      const timedOut = new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('operation has timed out')), ms);
      });
      return Promise.race([this.emitWithAck(event, payload), timedOut]).finally(() =>
        clearTimeout(timer),
      );
    },
  }));

  open() {
    this.connected = true;
    this.emit('connect');
  }
  drop(reason = 'transport close') {
    this.connected = false;
    this.emit('disconnect', reason);
  }
  refuseConnection(message: string) {
    this.active = false;
    this.emit('connect_error', new Error(message));
  }
  /** The payloads of one event, oldest first. */
  payloads(event: string): unknown[] {
    return this.sent.filter((s) => s.event === event).map((s) => s.payload);
  }
}

/** One fake per namespace, and the factory that hands them out. */
export function fakeSockets(replies: Replies = {}) {
  const sockets: Record<Namespace, FakeSocket> = {
    play: new FakeSocket(replies),
    host: new FakeSocket(replies),
  };
  const create = vi.fn((ns: Namespace) => sockets[ns] as unknown as GameSocket);
  return { ...sockets, create };
}
