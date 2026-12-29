import type {
  Ack,
  HostClientToServerEvents,
  HostServerToClientEvents,
  PlayClientToServerEvents,
  PlayServerToClientEvents,
} from '@quizarena/shared';
import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import { afterEach, vi } from 'vitest';
import { randomIp } from './testApi.js';

type Instance = { url: string; cookieFor: (userId: string) => Promise<string> };
type AckData<F> = F extends (payload: never, ack: (res: Ack<infer D>) => void) => void ? D : never;
type PayloadOf<F> = F extends (payload: infer P, ...rest: never[]) => void ? P : never;

const open: Socket[] = [];
afterEach(() => {
  open.splice(0).forEach((socket) => socket.disconnect());
});

export class TestClient<
  ToServer extends object = PlayClientToServerEvents,
  ToClient extends object = PlayServerToClientEvents,
> {
  /** Everything received, oldest first. */
  readonly events: { event: string; payload: unknown }[] = [];

  constructor(readonly socket: Socket) {
    open.push(socket);
    socket.onAny((event: string, payload: unknown) => this.events.push({ event, payload }));
  }

  /** The whole ack. */
  ask<E extends keyof ToServer & string>(
    event: E,
    payload: PayloadOf<ToServer[E]>,
  ): Promise<Ack<AckData<ToServer[E]>>> {
    return this.socket.timeout(3000).emitWithAck(event, payload) as Promise<
      Ack<AckData<ToServer[E]>>
    >;
  }

  /** The data of a positive ack. */
  async get<E extends keyof ToServer & string>(
    event: E,
    payload: PayloadOf<ToServer[E]>,
  ): Promise<AckData<ToServer[E]>> {
    const res = await this.ask(event, payload);
    if (!res.ok) throw new Error(`${event}: ${res.code}`);
    return res.data;
  }

  all<E extends keyof ToClient & string>(event: E): PayloadOf<ToClient[E]>[] {
    return this.events
      .filter((e) => e.event === event)
      .map((e) => e.payload as PayloadOf<ToClient[E]>);
  }

  /** Waits until an event with these properties has arrived. */
  async saw<E extends keyof ToClient & string>(
    event: E,
    matches: (payload: PayloadOf<ToClient[E]>) => boolean = () => true,
    timeout = 3000,
  ): Promise<PayloadOf<ToClient[E]>> {
    return vi.waitFor(
      () => {
        const found = this.all(event).find(matches);
        if (!found) throw new Error(`no ${event}, only ${this.events.map((e) => e.event).join()}`);
        return found;
      },
      { timeout, interval: 10 },
    );
  }
}
export type HostClient = TestClient<HostClientToServerEvents, HostServerToClientEvents>;

export async function connect(socket: Socket): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
}

const options = (headers: Record<string, string>, auth: object = {}) => ({
  transports: ['websocket'],
  auth: { v: 1, ...auth },
  reconnection: false,
  forceNew: true,
  extraHeaders: { 'x-forwarded-for': randomIp(), ...headers },
});

export async function playerOn(
  instance: Instance,
  ip = randomIp(),
  auth: { bypass?: string } = {},
): Promise<TestClient> {
  const socket = io(`${instance.url}/play`, options({ 'x-forwarded-for': ip }, auth));
  const client = new TestClient(socket);
  await connect(socket);
  return client;
}

export async function hostOn(instance: Instance, userId: string): Promise<HostClient> {
  const cookie = await instance.cookieFor(userId);
  const socket = io(`${instance.url}/host`, options({ cookie }));
  const client: HostClient = new TestClient(socket);
  await connect(socket);
  return client;
}

export async function join(client: TestClient, code: string, nickname: string) {
  return client.get('player:join', { code, nickname, clientMsgId: randomUUID() });
}

export const answer = (client: TestClient, gameId: string, qIndex: number, optionIds: string[]) =>
  client.ask('answer:submit', { gameId, qIndex, optionIds, clientMsgId: randomUUID() });
