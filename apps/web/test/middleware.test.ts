import { configureStore } from '@reduxjs/toolkit';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaySocket } from '../src/socket/client';
import { socketMiddleware } from '../src/socket/middleware';
import { connectionActions, connectionReducer } from '../src/store/connectionSlice';

class FakeSocket extends EventEmitter {
  connected = false;
  active = true;
  io = new EventEmitter();
  connect = vi.fn(() => this);
  emitWithAck = vi.fn<(event: string, payload: { t0: number }) => Promise<unknown>>(() =>
    Promise.resolve({ ok: true, data: { serverNow: Date.now(), instance: 'server-1' } }),
  );
  timeout = vi.fn(() => ({ emitWithAck: this.emitWithAck }));
  open() {
    this.connected = true;
    this.emit('connect');
  }
  drop(reason = 'transport close') {
    this.connected = false;
    this.emit('disconnect', reason);
  }
}

function setup() {
  const socket = new FakeSocket();
  const create = vi.fn(() => socket as unknown as PlaySocket);
  const store = configureStore({
    reducer: { connection: connectionReducer },
    middleware: (getDefault) =>
      getDefault().concat(socketMiddleware(create, { url: 'http://api', syncEveryMs: 5000 })),
  });
  store.dispatch(connectionActions.connectRequested());
  return { socket, store, create, state: () => store.getState().connection };
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('socketMiddleware', () => {
  it('creates one socket and connects it', () => {
    const { socket, create, state } = setup();
    expect(create).toHaveBeenCalledWith('http://api');
    expect(socket.connect).toHaveBeenCalled();
    expect(state().status).toBe('connecting');
  });

  it('runs 5 quick syncs on connect, then one every 5 s', async () => {
    const { socket, state } = setup();
    socket.open();
    await wait(1000);
    expect(socket.emitWithAck).toHaveBeenCalledTimes(5);
    expect(socket.emitWithAck).toHaveBeenCalledWith('time:sync', {
      t0: expect.any(Number) as number,
    });
    expect(socket.timeout).toHaveBeenCalledWith(3000);
    expect(state()).toMatchObject({ status: 'connected', instance: 'server-1' });
    await wait(5000);
    expect(socket.emitWithAck).toHaveBeenCalledTimes(6);
  });

  it('skips a tick while the socket is not connected', async () => {
    const { socket } = setup();
    socket.open();
    await wait(1000);
    socket.connected = false;
    await wait(20_000);
    expect(socket.emitWithAck).toHaveBeenCalledTimes(5);
  });

  it('stops syncing after a disconnect', async () => {
    const { socket, state } = setup();
    socket.open();
    await wait(1000);
    socket.drop();
    socket.connected = true; // even if the flag flips back, the old timer must be gone
    await wait(20_000);
    expect(socket.emitWithAck).toHaveBeenCalledTimes(5);
    expect(state().status).toBe('reconnecting');
  });

  it('ignores a sync that times out or is refused', async () => {
    const { socket, state } = setup();
    socket.emitWithAck
      .mockRejectedValueOnce(new Error('operation has timed out'))
      .mockResolvedValue({ ok: false, code: 'BAD_REQUEST', message: 'no' });
    socket.open();
    await wait(1000);
    expect(state().samples).toHaveLength(0);
    expect(state().status).toBe('connected');
  });

  it('shows reconnecting on each attempt', () => {
    const { socket, state } = setup();
    socket.io.emit('reconnect_attempt', 1);
    expect(state().status).toBe('reconnecting');
  });

  it('fails on a protocol mismatch', () => {
    const { socket, state } = setup();
    socket.active = false; // the server refused the handshake; socket.io will not retry
    socket.emit('connect_error', new Error('PROTOCOL_MISMATCH'));
    expect(state()).toMatchObject({ status: 'error', lastError: 'PROTOCOL_MISMATCH' });
  });

  it('connects again on request after the server refused or closed the connection', () => {
    const { socket, store, create } = setup();
    socket.open();
    socket.drop('io server disconnect');
    store.dispatch(connectionActions.connectRequested());
    expect(create).toHaveBeenCalledTimes(1);
    expect(socket.connect).toHaveBeenCalledTimes(2);
  });

  it('keeps the connected state when reconnect is pressed while connected', () => {
    const { socket, store, state } = setup();
    socket.open();
    store.dispatch(connectionActions.connectRequested());
    expect(state().status).toBe('connected');
  });
});
