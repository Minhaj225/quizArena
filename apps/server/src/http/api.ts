import express, { type Router } from 'express';
import type { Redis } from 'ioredis';
import type { Config } from '../config.js';
import { createGameStore } from '../game/gameStore.js';
import { csrfGuard, jsonOnly } from './middleware/csrf.js';
import { authRoutes } from './routes/auth.js';
import { gameRoutes } from './routes/games.js';
import { quizRoutes } from './routes/quizzes.js';
import { roomRoutes } from './routes/rooms.js';

/** Everything under /api. */
export function createApi(deps: { config: Config; redis: Redis }): Router {
  const api = express.Router();
  const store = createGameStore(deps.redis);
  api.use(csrfGuard(deps.config.corsOrigins));
  api.use(jsonOnly);
  // Express's 100 kB default is less than a quiz of 50 long questions.
  api.use(express.json({ limit: '512kb' }));
  api.use('/auth', authRoutes(deps));
  api.use('/quizzes', quizRoutes(deps));
  api.use('/games', gameRoutes({ ...deps, store }));
  api.use('/rooms', roomRoutes({ ...deps, store }));
  return api;
}
