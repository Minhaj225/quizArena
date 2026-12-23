import type { RoomInfo } from '@quizarena/shared';
import { Router } from 'express';
import type { Redis } from 'ioredis';
import type { GameStore } from '../../game/gameStore.js';
import { createRateLimit } from '../middleware/rateLimit.js';

/** Lets a player check a code before choosing a nickname. No login. */
export function roomRoutes({ redis, store }: { redis: Redis; store: GameStore }): Router {
  const router = Router();
  const perIp = createRateLimit(redis, { name: 'room', points: 60, perSec: 60 });

  router.get('/:code', async (req, res) => {
    await perIp.hit(req.ip ?? '', res);
    const { code } = req.params;
    const room = /^\d{6}$/.test(code) ? await store.findRoom(code) : null;
    const body: RoomInfo =
      room && room.phase !== 'ENDED'
        ? { exists: true, locked: room.locked, phase: room.phase }
        : { exists: false, locked: false, phase: null };
    res.json(body);
  });

  return router;
}
