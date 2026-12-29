import type http from 'node:http';
import { ErrorCode, HandshakeAuthSchema, NAMESPACES, PROTOCOL_VERSION } from '@quizarena/shared';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Redis } from 'ioredis';
import { Server, type Socket } from 'socket.io';
import { authenticate } from '../auth/accessToken.js';
import type { Config } from '../config.js';
import type { GameService } from '../game/gameService.js';
import { createRateLimit } from '../http/middleware/rateLimit.js';
import type { Logger } from '../logger.js';
import type { Metrics } from '../metrics.js';
import { sameSecret } from '../secret.js';
import type { HostSocketData } from './broadcaster.js';
import { clientIp } from './clientIp.js';
import { registerHost } from './handlers/host.js';
import { registerPlayer } from './handlers/player.js';
import { registerTimeSync } from './handlers/timeSync.js';

/**
 * CORS headers do not apply to WebSockets, so the server has to check Origin itself. Allowed: no
 * Origin (not a browser), a configured origin, or a page served by this API.
 */
function originAllowed({ headers }: http.IncomingMessage, origins: string[]): boolean {
  const { origin, host } = headers;
  if (!origin || origins.includes(origin)) return true;
  return URL.canParse(origin) && new URL(origin).host === host;
}

/** Not attached to an HTTP server yet. */
export function createIo(deps: {
  config: Config;
  pub: Redis;
  sub: Redis;
  channelPrefix?: string;
}): Server {
  const { corsOrigins } = deps.config;
  return new Server({
    // WebSocket only, so no sticky sessions are needed (PLAN.md D11).
    transports: ['websocket'],
    cors: { origin: corsOrigins, credentials: true },
    allowRequest: (req, callback) => callback(null, originAllowed(req, corsOrigins)),
    pingInterval: 25_000,
    pingTimeout: 20_000,
    adapter: createAdapter(deps.pub, deps.sub, {
      key: deps.channelPrefix ?? 'socket.io',
      // How long to wait for another replica to say who is connected. It may just have died.
      requestsTimeout: 500,
    }),
  });
}

function checkProtocol(socket: Socket, next: (err?: Error) => void): void {
  const auth = HandshakeAuthSchema.safeParse(socket.handshake.auth);
  const matches = auth.success && auth.data.v === PROTOCOL_VERSION;
  next(matches ? undefined : new Error(ErrorCode.PROTOCOL_MISMATCH));
}

/** 500 simulated players come from one address, where a classroom has far fewer. */
function mayBypassLimits(socket: Socket, token: string | undefined): boolean {
  if (!token) return false;
  const auth = HandshakeAuthSchema.safeParse(socket.handshake.auth);
  return auth.success && sameSecret(auth.data.bypass ?? '', token);
}

export function registerNamespaces(
  io: Server,
  deps: {
    config: Config;
    logger: Logger;
    redis: Redis;
    service: GameService;
    onAnswer: Metrics['answered'];
    now?: () => number;
  },
): void {
  const { config, logger, redis, service, onAnswer, now = Date.now } = deps;
  const timeSync = { instanceId: config.instanceId, now, logger };
  const joinsPerIp = createRateLimit(redis, { name: 'join', points: 60, perSec: 60 });

  const play = io.of(NAMESPACES.play);
  play.use(checkProtocol);
  play.on('connection', (socket) => {
    logger.debug({ socketId: socket.id }, 'player socket connected');
    registerTimeSync(socket, timeSync);
    const ip = clientIp(socket.handshake, config.trustProxy);
    const skipJoinLimit = mayBypassLimits(socket, config.rateLimitBypassToken);
    registerPlayer(socket, { service, joinsPerIp, ip, skipJoinLimit, logger, onAnswer });
  });

  const host = io.of(NAMESPACES.host);
  host.use(checkProtocol);
  host.use((socket, next) => {
    // Checked once: the access token may expire while the connection stays open.
    void authenticate(socket.handshake.headers.cookie, config).then((userId) => {
      if (!userId) return next(new Error(ErrorCode.UNAUTHORIZED));
      Object.assign(socket.data as HostSocketData, { userId });
      next();
    });
  });
  host.on('connection', (socket) => {
    logger.debug({ socketId: socket.id }, 'host socket connected');
    registerTimeSync(socket, timeSync);
    registerHost(socket, { service, logger });
  });
}
