import {
  AttachSchema,
  GameRefSchema,
  KickSchema,
  LockSchema,
  QuestionRefSchema,
} from '@quizarena/shared';
import type { Socket } from 'socket.io';
import type { z } from 'zod';
import type { GameService } from '../../game/gameService.js';
import type { Logger } from '../../logger.js';
import { gameRoom, type HostSocketData } from '../broadcaster.js';
import { on } from '../on.js';

export function registerHost(socket: Socket, deps: { service: GameService; logger: Logger }): void {
  const { service, logger } = deps;
  const data = socket.data as HostSocketData;

  /** Every host event names a game, which has to belong to this host. */
  function onOwn<T extends { gameId: string }>(
    event: string,
    schema: z.ZodType<T>,
    handler: (payload: T) => Promise<object | void>,
  ): void {
    on(socket, event, schema, logger, async (payload) => {
      await service.authorise(payload.gameId, data.userId);
      return handler(payload);
    });
  }

  onOwn('host:attach', AttachSchema, async ({ gameId, role }) => {
    const previous = data.gameId;
    if (previous && previous !== gameId) {
      await socket.leave(gameRoom(previous));
      service.presenceChanged(previous);
    }
    Object.assign(data, { gameId, role });
    await socket.join(gameRoom(gameId));
    return { snapshot: await service.attach(gameId, role) };
  });
  onOwn('lobby:lock', LockSchema, ({ gameId, locked }) => service.lock(gameId, locked));
  onOwn('player:kick', KickSchema, ({ gameId, playerId }) => service.kick(gameId, playerId));
  onOwn('game:start', GameRefSchema, ({ gameId }) => service.start(gameId));
  onOwn('question:close', QuestionRefSchema, ({ gameId, qIndex }) =>
    service.closeQuestion(gameId, qIndex),
  );
  onOwn('question:next', QuestionRefSchema, ({ gameId, qIndex }) => service.next(gameId, qIndex));
  onOwn('game:end', GameRefSchema, ({ gameId }) => service.end(gameId));

  socket.on('disconnect', () => {
    if (data.gameId) service.presenceChanged(data.gameId);
  });
}
