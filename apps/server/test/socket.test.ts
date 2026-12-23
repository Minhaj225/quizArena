import type { Ack, PlayClientToServerEvents, TimeSyncResponse } from '@quizarena/shared';
import {
  io as connect,
  type ManagerOptions,
  type Socket,
  type SocketOptions,
} from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startInstance, TEST_REDIS_URL } from './helpers/startInstance.js';

type Client = Socket<Record<never, never>, PlayClientToServerEvents>;
type Instance = Awaited<ReturnType<typeof startInstance>>;

let a: Instance;
let b: Instance;
const clients: Client[] = [];

function client(instance: Instance, opts: Partial<ManagerOptions & SocketOptions> = {}): Client {
  const socket: Client = connect(`${instance.url}/play`, {
    transports: ['websocket'],
    auth: { v: 1 },
    reconnection: false,
    ...opts,
  });
  clients.push(socket);
  return socket;
}

const connected = (socket: Client) =>
  new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });

const connectError = (socket: Client) =>
  new Promise<Error>((resolve) => socket.once('connect_error', resolve));

const timeSync = (socket: Client): Promise<Ack<TimeSyncResponse>> =>
  socket.timeout(2000).emitWithAck('time:sync', { t0: Date.now() });

beforeAll(async () => {
  a = await startInstance({ instanceId: 'A', group: 'test-ab', redisUrl: TEST_REDIS_URL });
  b = await startInstance({ instanceId: 'B', group: 'test-ab', redisUrl: TEST_REDIS_URL });
});
afterEach(() => {
  clients.splice(0).forEach((socket) => socket.disconnect());
});
afterAll(async () => {
  await a?.close();
  await b?.close();
});

describe('/play', () => {
  it('connects with v=1 and time:sync returns server time and instance', async () => {
    const socket = client(b);
    await connected(socket);
    const res = await timeSync(socket);
    expect(res).toMatchObject({ ok: true, data: { instance: 'B' } });
    if (!res.ok) throw new Error('unreachable');
    expect(Math.abs(res.data.serverNow - Date.now())).toBeLessThan(1000);
  });

  it.each([
    ['a wrong protocol version', { auth: { v: 999 } }],
    ['no auth at all', { auth: undefined }],
  ])('rejects %s', async (_name, opts) => {
    const err = await connectError(client(a, opts));
    expect(err.message).toBe('PROTOCOL_MISMATCH');
  });

  it('answers a malformed time:sync with BAD_REQUEST', async () => {
    const socket = client(a);
    await connected(socket);
    const res: unknown = await socket
      .timeout(2000)
      .emitWithAck('time:sync', 'x' as unknown as { t0: number });
    expect(res).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
  });

  it.each([
    ['no payload', []],
    ['an extra argument', [{ t0: 1 }, 'extra']],
  ])('answers time:sync with %s with BAD_REQUEST', async (_name, args) => {
    const socket = client(a);
    await connected(socket);
    const raw = socket.timeout(2000) as unknown as {
      emitWithAck: (event: string, ...args: unknown[]) => Promise<unknown>;
    };
    await expect(raw.emitWithAck('time:sync', ...args)).resolves.toMatchObject({
      ok: false,
      code: 'BAD_REQUEST',
    });
  });

  it('refuses a browser on another origin', async () => {
    const socket = client(a, { extraHeaders: { origin: 'https://evil.test' } });
    await expect(connectError(socket)).resolves.toBeInstanceOf(Error);
    expect(socket.connected).toBe(false);
  });

  it('accepts the configured origin and the API own origin', async () => {
    const own = a.url; // the raw WebSocket check in DEPLOYMENT.md §7.3 runs from the API itself
    for (const origin of ['http://localhost:5173', own]) {
      await connected(client(a, { extraHeaders: { origin } }));
    }
  });

  it('survives an emit without an ack callback', async () => {
    const socket = client(a);
    await connected(socket);
    (socket as unknown as Socket).emit('time:sync', { t0: 1 });
    (socket as unknown as Socket).emit('time:sync');
    await expect(timeSync(socket)).resolves.toMatchObject({ ok: true });
  });

  it('refuses long-polling', async () => {
    const socket = client(a, { transports: ['polling'], timeout: 2000 });
    await expect(connectError(socket)).resolves.toBeInstanceOf(Error);
    expect(socket.connected).toBe(false);
  });

  it('spans instances through the redis adapter', async () => {
    await Promise.all([connected(client(a)), connected(client(b))]);
    await expect.poll(async () => (await a.io.of('/play').fetchSockets()).length).toBe(2);
  });
});

describe('closing an instance (rolling restart)', () => {
  it('drops connected clients in a way they reconnect from', async () => {
    const c = await startInstance({ instanceId: 'C', redisUrl: TEST_REDIS_URL });
    const socket = client(c);
    await connected(socket);
    const reason = new Promise<string>((resolve) => socket.once('disconnect', resolve));
    await c.close();
    // socket.io-client does not auto-reconnect after 'io server disconnect'.
    await expect(reason).resolves.toBe('transport close');
  });
});
