import { randomInt, randomUUID } from 'node:crypto';
import net, { type AddressInfo } from 'node:net';
import { startInstance, TEST_REDIS_URL } from '../../apps/server/test/helpers/startInstance.js';
import { createGameStore } from '../../apps/server/src/game/gameStore.js';
import { createRedis } from '../../apps/server/src/infra/redis.js';
import type { Logger } from '../../apps/server/src/logger.js';

export const TOKEN = 'load-test-token-1';

/** Two replicas behind one address, as Caddy does it: each new connection goes to a live one. */
export async function startCluster({ delayMs = 0 } = {}) {
  const group = `test-load-${randomUUID()}`;
  const start = (instanceId: string) =>
    startInstance({
      ...{ instanceId, redisUrl: TEST_REDIS_URL, group },
      env: { RATE_LIMIT_BYPASS_TOKEN: TOKEN },
      mailer: { enabled: false, send: () => Promise.resolve() },
    });
  const replicas = await Promise.all([start('one'), start('two')]);
  const live = replicas.map(({ url }) => Number(new URL(url).port));
  let next = 0;
  const connections = new Set<net.Socket>();
  const proxy = net.createServer((client) => {
    const upstream = net.connect(live[(next += 1) % live.length] as number, '127.0.0.1');
    connections.add(client);
    const drop = () => [client, upstream].forEach((socket) => socket.destroy());
    client.on('error', drop).on('close', drop);
    upstream.on('error', drop).on('close', drop);
    if (delayMs === 0) {
      client.pipe(upstream).pipe(client);
      return;
    }
    // Like the way to a server far away.
    client.on('data', (data) => setTimeout(() => upstream.write(data), delayMs));
    upstream.on('data', (data) => setTimeout(() => client.write(data), delayMs));
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));

  const redis = createRedis(TEST_REDIS_URL, undefined, { warn: () => {} } as unknown as Logger);
  const [first, second] = replicas;
  return {
    url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    store: createGameStore(redis, { group }),
    /** From an address of its own, because only 20 accounts an hour may come from one. */
    account: async () => {
      const account = { email: `host-${randomUUID()}@example.com`, password: 'correct horse' };
      const headers = {
        ...{ origin: 'http://localhost:5173', 'content-type': 'application/json' },
        'x-forwarded-for': `10.9.${randomInt(256)}.${randomInt(256)}`,
      };
      const body = JSON.stringify({ ...account, name: 'Host' });
      const res = await fetch(`${second.url}/api/auth/register`, { method: 'POST', headers, body });
      if (!res.ok) throw new Error(`register: ${res.status}`);
      return account;
    },
    /** Everyone loses the connection, and both replicas stay up. */
    dropAll: () => {
      for (const client of connections) client.destroy();
      connections.clear();
    },
    killFirst: async () => {
      live.shift();
      await first.kill();
    },
    async close(killed = false) {
      proxy.close();
      await second.close();
      if (!killed) await first.close();
      redis.disconnect();
    },
  };
}
