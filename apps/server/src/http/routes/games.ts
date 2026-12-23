import { CreateGameSchema, ErrorCode, type CreatedGame } from '@quizarena/shared';
import { Router } from 'express';
import type { Redis } from 'ioredis';
import { isValidObjectId, Types } from 'mongoose';
import type { Config } from '../../config.js';
import type { GameStore } from '../../game/gameStore.js';
import { QuizModel } from '../../models/quiz.js';
import { HttpError, notFound, parseBody } from '../errors.js';
import { createRateLimit } from '../middleware/rateLimit.js';
import { requireAuth, userIdOf } from '../middleware/requireAuth.js';

export function gameRoutes(deps: { config: Config; redis: Redis; store: GameStore }): Router {
  const { config, redis, store } = deps;
  const router = Router();
  // Every game keeps a copy of its quiz in Redis for hours, and Redis is small.
  const perHost = createRateLimit(redis, { name: 'game', points: 30, perSec: 3600 });
  router.use(requireAuth(config));

  router.post('/', async (req, res) => {
    const { quizId } = parseBody(CreateGameSchema, req);
    const hostId = userIdOf(res);
    const quiz = isValidObjectId(quizId)
      ? await QuizModel.findOne({ _id: quizId, ownerId: hostId })
      : null;
    if (!quiz) throw notFound('Quiz');
    if (quiz.status !== 'published') {
      throw new HttpError(422, ErrorCode.QUIZ_INCOMPLETE, 'Publish the quiz first');
    }
    await perHost.hit(hostId, res);
    const { title, questions } = quiz.toObject();
    const gameId = new Types.ObjectId().toString();
    const code = await store.create({ gameId, hostId, quizId, quiz: { title, questions } });
    const body: CreatedGame = { gameId, code };
    res.status(201).json(body);
  });

  return router;
}
