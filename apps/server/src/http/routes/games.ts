import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  CreateGameSchema,
  ErrorCode,
  resultsFileName,
  type CreatedGame,
  type GameResultsResponse,
} from '@quizarena/shared';
import { Router } from 'express';
import type { Redis } from 'ioredis';
import { isValidObjectId, Types } from 'mongoose';
import type { Config } from '../../config.js';
import type { GameStore } from '../../game/gameStore.js';
import { QuizModel } from '../../models/quiz.js';
import { csvLines } from '../../results/csv.js';
import { findSession, listGames, readResults } from '../../results/readResults.js';
import { HttpError, notFound, parseBody } from '../errors.js';
import { createRateLimit } from '../middleware/rateLimit.js';
import { requireAuth, userIdOf } from '../middleware/requireAuth.js';

/** The emailed results of a game. */
export type Reports = {
  /** False when this server sends no emails. */
  enabled: boolean;
  /** Sends the report of a saved game once more. */
  send: (gameId: string) => Promise<void>;
};

export function gameRoutes(deps: {
  config: Config;
  redis: Redis;
  store: GameStore;
  reports: Reports;
}): Router {
  const { config, redis, store, reports } = deps;
  const router = Router();
  // Every game keeps a copy of its quiz in Redis for hours, and Redis is small.
  const perHost = createRateLimit(redis, { name: 'game', points: 30, perSec: 3600 });
  // Resend's free plan sends 100 emails a day, for all hosts together.
  const reportsPerHost = createRateLimit(redis, { name: 'report', points: 5, perSec: 3600 });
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

  router.get('/', async (_req, res) => {
    res.json(await listGames(userIdOf(res)));
  });

  router.get('/:id', async (req, res) => {
    const { id } = req.params;
    if (!isValidObjectId(id)) throw notFound('Game');
    const hostId = userIdOf(res);
    // Redis first: it knows the games that MongoDB does not have yet, also while MongoDB is down.
    const state = await store.state(id);
    let body: GameResultsResponse;
    if (state?.hostId === hostId && !state.saved) {
      const ended = state.phase === 'ENDED';
      if (ended) await store.listUnsaved(id);
      body = { state: ended ? 'saving' : 'live' };
    } else {
      const results = await readResults(id, hostId);
      if (!results) throw notFound('Game');
      body = { state: 'saved', results: { ...results, emailEnabled: reports.enabled } };
    }
    res.json(body);
  });

  router.get('/:id/results.csv', async (req, res) => {
    const { id } = req.params;
    const found = isValidObjectId(id) ? await findSession(id, userIdOf(res)) : null;
    if (!found) throw notFound('Game');
    const fileName = resultsFileName(found.session.code, found.session.endedAt.toISOString());
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    // An error halfway breaks the connection, so nobody takes half a file for the whole.
    await pipeline(Readable.from(csvLines(id, found.questions)), res).catch((err: unknown) => {
      req.log.warn({ err }, 'csv download broke off');
    });
  });

  router.post('/:id/email-report', async (req, res) => {
    const { id } = req.params;
    const hostId = userIdOf(res);
    const found = isValidObjectId(id) ? await findSession(id, hostId) : null;
    if (!found) throw notFound('Game');
    if (!reports.enabled) {
      const message = 'Email reports are not set up on this server';
      throw new HttpError(409, ErrorCode.CONFLICT, message);
    }
    await reportsPerHost.hit(hostId, res);
    await reports.send(id);
    res.status(202).json({});
  });

  return router;
}
