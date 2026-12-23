import { ErrorCode, LoginSchema, RegisterSchema, type UserDto } from '@quizarena/shared';
import { Router, type Response } from 'express';
import type { Redis } from 'ioredis';
import { mongo, type HydratedDocument } from 'mongoose';
import { signAccessToken } from '../../auth/accessToken.js';
import {
  clearAuthCookies,
  readCookie,
  REFRESH_COOKIE,
  setAuthCookies,
} from '../../auth/cookies.js';
import { hashPassword, verifyPassword } from '../../auth/password.js';
import { revokeSession, rotateSession, startSession } from '../../auth/sessions.js';
import type { Config } from '../../config.js';
import { UserModel, type User } from '../../models/user.js';
import { HttpError, parseBody } from '../errors.js';
import { createRateLimit } from '../middleware/rateLimit.js';
import { requireAuth, unauthorized, userIdOf } from '../middleware/requireAuth.js';

const toDto = (user: HydratedDocument<User>): UserDto => ({
  id: user.id,
  email: user.email,
  name: user.name,
});

const DUPLICATE_KEY = 11_000;

export function authRoutes({ config, redis }: { config: Config; redis: Redis }): Router {
  const router = Router();
  const registerPerIp = createRateLimit(redis, { name: 'register', points: 20, perSec: 3600 });
  const loginPerIp = createRateLimit(redis, { name: 'login-ip', points: 60, perSec: 60 });
  const loginPerEmail = createRateLimit(redis, { name: 'login', points: 5, perSec: 60 });

  async function logIn(res: Response, userId: string): Promise<void> {
    const refresh = await startSession(userId, config.refreshTokenTtlSec);
    setAuthCookies(res, { access: await signAccessToken(userId, config), refresh }, config);
  }

  router.post('/register', async (req, res) => {
    const { password, ...profile } = parseBody(RegisterSchema, req);
    await registerPerIp.hit(req.ip ?? '', res);
    const passwordHash = await hashPassword(password);
    let user: HydratedDocument<User>;
    try {
      user = await UserModel.create({ ...profile, passwordHash });
    } catch (err) {
      // The unique index decides, so simultaneous registrations are safe.
      if (err instanceof mongo.MongoServerError && err.code === DUPLICATE_KEY) {
        const message = 'An account with this email already exists';
        throw new HttpError(409, ErrorCode.EMAIL_TAKEN, message, { field: 'email' });
      }
      throw err;
    }
    const dto = toDto(user);
    await logIn(res, dto.id);
    res.status(201).json(dto);
  });

  router.post('/login', async (req, res) => {
    const { email, password } = parseBody(LoginSchema, req);
    const ip = req.ip ?? '';
    await loginPerIp.hit(ip, res);
    await loginPerEmail.hit(`${ip}:${email}`, res);
    const user = await UserModel.findOne({ email });
    const valid = await verifyPassword(user?.passwordHash ?? null, password);
    if (!user || !valid) throw unauthorized('Wrong email or password');
    await loginPerEmail.reset(`${ip}:${email}`);
    const dto = toDto(user);
    await logIn(res, dto.id);
    res.json(dto);
  });

  router.post('/refresh', async (req, res) => {
    const token = readCookie(req.headers.cookie, REFRESH_COOKIE);
    const session = token ? await rotateSession(token, config.refreshTokenTtlSec) : null;
    if (!session) {
      clearAuthCookies(res, config);
      throw unauthorized();
    }
    const access = await signAccessToken(session.userId, config);
    setAuthCookies(res, { access, refresh: session.token }, config);
    res.status(204).end();
  });

  router.post('/logout', async (req, res) => {
    const token = readCookie(req.headers.cookie, REFRESH_COOKIE);
    if (token) await revokeSession(token);
    clearAuthCookies(res, config);
    res.status(204).end();
  });

  router.get('/me', requireAuth(config), async (_req, res) => {
    const user = await UserModel.findById(userIdOf(res));
    if (!user) throw unauthorized();
    res.json(toDto(user));
  });

  return router;
}
