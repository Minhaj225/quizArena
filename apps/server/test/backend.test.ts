import type { Socket as TcpSocket } from 'node:net';
import { PROTOCOL_VERSION } from '@quizarena/shared';
import { io as connect } from 'socket.io-client';
import { expect, it } from 'vitest';
import { startInstance, TEST_REDIS_URL } from './helpers/startInstance.js';

it('stops in time although a sleeping phone does not confirm the goodbye', async () => {
  const server = await startInstance({ instanceId: 'stop', redisUrl: TEST_REDIS_URL });
  const phone = connect(`${server.url}/play`, {
    transports: ['websocket'],
    auth: { v: PROTOCOL_VERSION },
    reconnection: false,
  });
  await new Promise<void>((resolve) => phone.on('connect', resolve));
  const { ws } = phone.io.engine.transport as unknown as { ws: { _socket: TcpSocket } };
  ws._socket.pause();

  const startedAt = Date.now();
  await server.close();
  expect(Date.now() - startedAt).toBeLessThan(6000);
  ws._socket.destroy();
}, 40_000);
