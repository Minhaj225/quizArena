import type http from 'node:http';
import {
  ErrorCode,
  HandshakeAuthSchema,
  NAMESPACES,
  PROTOCOL_VERSION,
  type PlayClientToServerEvents,
  type PlayServerToClientEvents,
} from '@quizarena/shared';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Redis } from 'ioredis';
import { Server } from 'socket.io';
import type { Config } from '../config.js';
import type { Logger } from '../logger.js';
import { registerTimeSync } from './handlers/timeSync.js';

export function createSocketServer(
  httpServer: http.Server,
  deps: { config: Config; logger: Logger; pub: Redis; sub: Redis; now?: () => number },
): Server<PlayClientToServerEvents, PlayServerToClientEvents> {
  const { config, logger, pub, sub, now = Date.now } = deps;
  const io = new Server<PlayClientToServerEvents, PlayServerToClientEvents>(httpServer, {
    // WebSocket only, so no sticky sessions are needed (PLAN.md D11).
    transports: ['websocket'],
    cors: { origin: config.corsOrigins, credentials: true },
    pingInterval: 25_000,
    pingTimeout: 20_000,
    adapter: createAdapter(pub, sub),
  });

  const play = io.of(NAMESPACES.play);
  play.use((socket, next) => {
    const auth = HandshakeAuthSchema.safeParse(socket.handshake.auth);
    if (!auth.success || auth.data.v !== PROTOCOL_VERSION) {
      next(new Error(ErrorCode.PROTOCOL_MISMATCH));
      return;
    }
    next();
  });
  play.on('connection', (socket) => {
    logger.debug({ socketId: socket.id }, 'player socket connected');
    registerTimeSync(socket, { instanceId: config.instanceId, now });
  });

  return io;
}
