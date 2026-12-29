import {
  AnswerSchema,
  ErrorCode,
  JoinSchema,
  RejoinSchema,
  type PlayerSnapshot,
} from '@quizarena/shared';
import { RateLimiterMemory } from 'rate-limiter-flexible';
import type { Socket } from 'socket.io';
import { GameError, type GameService } from '../../game/gameService.js';
import { TOO_MANY_ATTEMPTS, type RateLimit } from '../../http/middleware/rateLimit.js';
import type { Logger } from '../../logger.js';
import type { Metrics } from '../../metrics.js';
import { gameRoom, playerRoom, type PlayerSocketData } from '../broadcaster.js';
import { on } from '../on.js';

const tooMany = () => new GameError(ErrorCode.RATE_LIMITED, TOO_MANY_ATTEMPTS);

export function registerPlayer(
  socket: Socket,
  deps: {
    service: GameService;
    joinsPerIp: RateLimit;
    ip: string;
    skipJoinLimit: boolean;
    logger: Logger;
    onAnswer: Metrics['answered'];
  },
): void {
  const { service, joinsPerIp, ip, skipJoinLimit, logger, onAnswer } = deps;
  // Who is playing is remembered here. A payload cannot claim to be someone else.
  const data = socket.data as PlayerSocketData;
  const answers = new RateLimiterMemory({ points: 5, duration: 1 });

  /** Rooms first and the snapshot after, so that no event falls in between. */
  async function takeSeat(gameId: string, playerId: string): Promise<PlayerSnapshot> {
    const { gameId: previous, playerId: previousPlayer } = data;
    if (previousPlayer && previousPlayer !== playerId) {
      await socket.leave(playerRoom(previousPlayer));
    }
    if (previous && previous !== gameId) {
      await socket.leave(gameRoom(previous));
      service.presenceChanged(previous);
    }
    Object.assign(data, { gameId, playerId });
    await socket.join([gameRoom(gameId), playerRoom(playerId)]);
    return service.enter(gameId, playerId);
  }

  on(socket, 'player:join', JoinSchema, logger, async (payload) => {
    if (!skipJoinLimit && (await joinsPerIp.take(ip)) !== null) throw tooMany();
    const seat = await service.join(payload);
    return { ...seat, snapshot: await takeSeat(seat.gameId, seat.playerId) };
  });

  // Not limited per IP: after a replica restart a whole classroom comes back from one address, and
  // the token is far too long to guess.
  on(socket, 'player:rejoin', RejoinSchema, logger, async (payload) => {
    const gameId = await service.rejoin(payload);
    return { snapshot: await takeSeat(gameId, payload.playerId) };
  });

  on(
    socket,
    'answer:submit',
    AnswerSchema,
    logger,
    async ({ gameId, qIndex, optionIds }) => {
      await answers.consume(socket.id).catch(() => {
        throw tooMany();
      });
      const { playerId } = data;
      if (!playerId || data.gameId !== gameId) throw new GameError(ErrorCode.NOT_FOUND);
      return service.submit({ gameId, playerId, qIndex, optionIds });
    },
    onAnswer,
  );

  socket.on('disconnect', () => {
    if (data.gameId) service.presenceChanged(data.gameId);
  });
}
