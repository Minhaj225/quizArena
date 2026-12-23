import { randomBytes, randomUUID } from 'node:crypto';
import { GAME_LIMITS, type Question } from '@quizarena/shared';
import { pino } from 'pino';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameStore } from '../src/game/gameStore.js';
import { createRedis } from '../src/infra/redis.js';
import { TEST_REDIS_URL } from './helpers/startInstance.js';

const redis = createRedis(TEST_REDIS_URL, undefined, pino({ level: 'silent' }));
afterAll(async () => {
  await redis.del(`${group}:games:active`);
  redis.disconnect();
});

let time = 0;
/** Keeps these games out of the sweep of a dev server that uses the same Redis. */
const group = `test-store-${process.pid}`;
const store = createGameStore(redis, { now: () => time, group });
const START = 1_800_000_000_000;
const offline = { host: false, players: new Set<string>() };

const options = ['a', 'b', 'c'].map((id) => ({ id, text: `Option ${id}` }));
const single: Question = {
  id: 'q1',
  type: 'single',
  text: 'One?',
  options,
  correctOptionIds: ['b'],
  timeLimitSec: 20,
  points: 1000,
};
const multi: Question = { ...single, id: 'q2', type: 'multi', correctOptionIds: ['c', 'a'] };

let gameId = '';
let code = '';
async function create(questions: Question[] = [single, multi]) {
  gameId = randomBytes(12).toString('hex');
  const quiz = { title: 'Capitals', questions };
  code = await store.create({ gameId, hostId: 'host', quizId: 'quiz', quiz });
}
const joinRaw = (nickname: string, clientMsgId: string = randomUUID()) =>
  store.join({ gameId, nickname, tokenHash: `hash-${nickname}`, clientMsgId });
async function join(nickname: string): Promise<string> {
  const result = await joinRaw(nickname);
  if (!result.ok) throw new Error(result.code);
  return result.playerId;
}
const submit = (playerId: string, optionIds: string[], qIndex = 0) =>
  store.submit({ gameId, playerId, qIndex, optionIds });
/** Moves the clock into the answer window of the current question. */
async function openWindow(afterMs = 0) {
  const state = await store.state(gameId);
  time = (state?.startsAt ?? 0) + afterMs;
}
async function snapshotOf(playerId: string) {
  const snapshot = await store.playerSnapshot(gameId, playerId, false);
  if (!snapshot) throw new Error('no snapshot');
  return snapshot;
}

beforeEach(async () => {
  time = START;
  await create();
});

describe('create', () => {
  it('reserves a 6-digit code that leads to the game', async () => {
    expect(code).toMatch(/^\d{6}$/);
    expect(await store.findRoom(code)).toEqual({ gameId, phase: 'LOBBY', locked: false });
    expect(await store.findRoom('nope')).toBeNull();
  });
});

describe('join', () => {
  it('lets only one of two simultaneous players have a nickname', async () => {
    const results = await Promise.all([joinRaw('Ana'), joinRaw('ANA')]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, code: 'NICKNAME_TAKEN' });
  });

  it('recognises a repeated request, also after the room was locked', async () => {
    const id = randomUUID();
    const first = await joinRaw('Ana', id);
    await store.setLocked(gameId, true);
    expect(await joinRaw('Ana', id)).toEqual(first);
    expect((await store.state(gameId))?.playerCount).toBe(1);
  });

  it('refuses players when locked, and lets them in again when unlocked', async () => {
    await store.setLocked(gameId, true);
    expect(await joinRaw('Ana')).toEqual({ ok: false, code: 'ROOM_LOCKED' });
    await store.setLocked(gameId, false);
    expect(await joinRaw('Ana')).toMatchObject({ ok: true });
  });

  it('refuses player 601', async () => {
    const names = Array.from({ length: GAME_LIMITS.players }, (_, i) => `Player ${i}`);
    const results = await Promise.all(names.map((name) => joinRaw(name)));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(await joinRaw('One more')).toEqual({ ok: false, code: 'ROOM_FULL' });
  });

  it('refuses players once the game has ended, or never existed', async () => {
    await store.end(gameId);
    expect(await joinRaw('Ana')).toEqual({ ok: false, code: 'NOT_FOUND' });
    gameId = 'f'.repeat(24);
    expect(await joinRaw('Ana')).toEqual({ ok: false, code: 'NOT_FOUND' });
  });
});

describe('checkSeat', () => {
  it('needs the right token', async () => {
    const playerId = await join('Ana');
    const check = (tokenHash: string, id = playerId) =>
      store.checkSeat({ gameId, playerId: id, tokenHash });
    expect(await check('hash-Ana')).toBe('OK');
    expect(await check('hash-Bob')).toBe('NOT_FOUND');
    expect(await check('hash-Ana', 'nobody')).toBe('NOT_FOUND');
    await store.kick(gameId, playerId);
    expect(await check('hash-Ana')).toBe('KICKED');
  });
});

describe('the answer window', () => {
  it.each([
    [-1, { ok: false, code: 'NOT_STARTED' }],
    [0, { ok: true, duplicate: false }],
    [20_000, { ok: true, duplicate: false }],
    [20_001, { ok: false, code: 'WINDOW_CLOSED' }],
  ])('at %i ms after the start', async (ms, expected) => {
    const ana = await join('Ana');
    await store.start(gameId);
    await openWindow(ms);
    expect(await submit(ana, ['b'])).toMatchObject(expected);
  });

  it('uses the time of the Redis server', async () => {
    const real = createGameStore(redis, { group });
    const ana = await join('Ana');
    await real.start(gameId);
    const state = await real.state(gameId);
    expect(Math.abs((state?.startsAt ?? 0) - Date.now() - 3000)).toBeLessThan(1000);
    const early = await real.submit({ gameId, playerId: ana, qIndex: 0, optionIds: ['b'] });
    expect(early).toEqual({ ok: false, code: 'NOT_STARTED' });
  });

  it('is closed for every other question and phase', async () => {
    const ana = await join('Ana');
    expect(await submit(ana, ['b'])).toEqual({ ok: false, code: 'NOT_STARTED' });
    await store.start(gameId);
    await openWindow();
    expect(await submit(ana, ['b'], 1)).toEqual({ ok: false, code: 'WINDOW_CLOSED' });
    await store.close(gameId, 0);
    expect(await submit(ana, ['b'])).toEqual({ ok: false, code: 'WINDOW_CLOSED' });
  });
});

describe('submit', () => {
  it('scores one of 20 simultaneous answers', async () => {
    const ana = await join('Ana');
    await store.start(gameId);
    await openWindow();
    const results = await Promise.all(Array.from({ length: 20 }, () => submit(ana, ['b'])));
    expect(results.filter((r) => r.ok && r.duplicate)).toHaveLength(19);
    await store.close(gameId, 0);
    const { reveal, me } = await snapshotOf(ana);
    expect(reveal?.distribution).toEqual({ a: 0, b: 1, c: 0 });
    expect(me).toMatchObject({ score: 1000, streak: 1 });
  });

  it('keeps the first answer, and confirms it again even after the question closed', async () => {
    const ana = await join('Ana');
    await store.start(gameId);
    await openWindow();
    await submit(ana, ['b']);
    await submit(ana, ['a']);
    await store.close(gameId, 0);
    expect(await submit(ana, ['b'])).toMatchObject({ ok: true, duplicate: true });
    expect((await snapshotOf(ana)).me).toMatchObject({ answer: ['b'], score: 1000 });
  });

  it('refuses unknown options, several answers to a single choice, and strangers', async () => {
    const ana = await join('Ana');
    await store.start(gameId);
    await openWindow();
    const bad = { ok: false, code: 'BAD_REQUEST' };
    expect(await submit(ana, ['z'])).toEqual(bad);
    expect(await submit(ana, ['a,b'])).toEqual(bad);
    expect(await submit(ana, ['a', 'b'])).toEqual(bad);
    expect(await submit('nobody', ['b'])).toEqual({ ok: false, code: 'NOT_FOUND' });
    await store.kick(gameId, ana);
    expect(await submit(ana, ['b'])).toEqual({ ok: false, code: 'KICKED' });
  });

  it('needs the exact set for multiple choice', async () => {
    await create([multi]);
    const [exact, part, extra] = await Promise.all([join('Ana'), join('Bob'), join('Cem')]);
    await store.start(gameId);
    await openWindow();
    await submit(exact, ['a', 'c']);
    await submit(part, ['a']);
    await submit(extra, ['a', 'b', 'c']);
    await store.close(gameId, 0);
    const results = await store.results(gameId, 0);
    const correct = Object.fromEntries(results.map((r) => [r.playerId, r.result.correct]));
    expect(correct).toEqual({ [exact]: true, [part]: false, [extra]: false });
  });

  it('reports when everyone has answered', async () => {
    const [ana, bob] = [await join('Ana'), await join('Bob')];
    await store.start(gameId);
    await openWindow();
    expect(await submit(ana, ['b'])).toMatchObject({ answered: 1, allAnswered: false });
    expect(await submit(bob, ['a'])).toMatchObject({ answered: 2, allAnswered: true });
  });
});

describe('joining late', () => {
  it('starts with the next question and holds nobody up', async () => {
    const ana = await join('Ana');
    await store.start(gameId);
    await openWindow();
    const late = await join('Late');
    expect((await snapshotOf(late)).me).toMatchObject({ canAnswer: false, score: 0 });
    expect(await submit(late, ['b'])).toEqual({ ok: false, code: 'NOT_STARTED' });
    expect(await submit(ana, ['b'])).toMatchObject({ allAnswered: true });
    await store.close(gameId, 0);
    expect((await store.results(gameId, 0)).map((r) => r.playerId)).toEqual([ana]);
    expect((await snapshotOf(late)).me.result).toBeNull();
    await store.next(gameId, 0);
    await openWindow();
    expect((await snapshotOf(late)).me.canAnswer).toBe(true);
    expect(await submit(late, ['a', 'c'], 1)).toMatchObject({ ok: true, allAnswered: false });
  });
});

describe('kick', () => {
  it('stops waiting for the kicked player', async () => {
    const [ana, bob, cem] = [await join('Ana'), await join('Bob'), await join('Cem')];
    await store.start(gameId);
    await openWindow();
    await submit(ana, ['b']);
    // Bob has answered and leaves with his answer; Cem is the one everybody waits for.
    await submit(bob, ['b']);
    expect(await store.kick(gameId, bob)).toEqual({ changed: true, allAnswered: false });
    expect(await store.kick(gameId, bob)).toMatchObject({ changed: false });
    expect(await store.kick(gameId, cem)).toEqual({ changed: true, allAnswered: true });
    expect(await store.kick(gameId, 'nobody')).toMatchObject({ changed: false });
    expect(await store.state(gameId)).toMatchObject({ playerCount: 1, answered: 1, expected: 1 });
  });
});

describe('transitions', () => {
  it('needs a player to start', async () => {
    expect(await store.start(gameId)).toEqual({ changed: false, reason: 'NO_PLAYERS' });
    await join('Ana');
    expect(await store.start(gameId)).toEqual({ changed: true });
    expect(await store.start(gameId)).toEqual({ changed: false });
    expect(await store.state(gameId)).toMatchObject({
      phase: 'QUESTION',
      qIndex: 0,
      startsAt: START + 3000,
      endsAt: START + 23_000,
      expected: 1,
    });
  });

  it('closes a question once', async () => {
    await join('Ana');
    await store.start(gameId);
    const results = await Promise.all(Array.from({ length: 10 }, () => store.close(gameId, 0)));
    expect(results.filter((r) => r.changed)).toHaveLength(1);
    expect(await store.close(gameId, 1)).toEqual({ changed: false });
  });

  it('moves one question on, however often Next is pressed', async () => {
    await join('Ana');
    await store.start(gameId);
    expect(await store.next(gameId, 0)).toEqual({ changed: false }); // not revealed yet
    await store.close(gameId, 0);
    await Promise.all([store.next(gameId, 0), store.next(gameId, 0)]);
    expect(await store.state(gameId)).toMatchObject({ phase: 'QUESTION', qIndex: 1, answered: 0 });
  });

  it('ends after the last question', async () => {
    const ana = await join('Ana');
    await store.start(gameId);
    await store.close(gameId, 0);
    await store.next(gameId, 0);
    await store.close(gameId, 1);
    expect(await store.next(gameId, 1)).toEqual({ changed: true });
    const snapshot = await snapshotOf(ana);
    expect(snapshot).toMatchObject({ phase: 'ENDED', question: null, reveal: null });
    expect(snapshot.podium).toEqual([{ rank: 1, nickname: 'Ana', score: 0 }]);
  });

  it('ends from the lobby or a reveal, but not in the middle of a question', async () => {
    await join('Ana');
    await store.start(gameId);
    expect(await store.end(gameId)).toEqual({ changed: false });
    await store.close(gameId, 0);
    expect(await store.end(gameId)).toEqual({ changed: true });
    expect(await store.end(gameId)).toEqual({ changed: false });
    await create();
    expect(await store.end(gameId)).toEqual({ changed: true });
  });

  it('does nothing for a game that does not exist', async () => {
    gameId = 'e'.repeat(24);
    const none = { changed: false };
    expect(await store.start(gameId)).toEqual(none);
    expect(await store.close(gameId, 0)).toEqual(none);
    expect(await store.next(gameId, 0)).toEqual(none);
    expect(await store.end(gameId)).toEqual(none);
    await store.setLocked(gameId, true);
    expect(await store.state(gameId)).toBeNull();
    expect(await store.hostSnapshot(gameId, offline)).toBeNull();
    expect(await store.playerSnapshot(gameId, 'x', false)).toBeNull();
    expect(await store.results(gameId, 0)).toEqual([]);
  });
});

describe('ranking', () => {
  it('goes by points, then answer time, then who joined first', async () => {
    const early = await join('Early'); // no answer
    await join('Later'); // no answer either
    const slow = await join('Slow');
    const fast = await join('Fast');
    const gone = await join('Gone');
    await create2Correct([
      [fast, 1000],
      [slow, 1001],
      [gone, 0],
    ]);
    await store.kick(gameId, gone);
    const { top, me } = await snapshotOf(early);
    expect(top.map((p) => p.nickname)).toEqual(['Fast', 'Slow', 'Early', 'Later']);
    expect(top.map((p) => p.rank)).toEqual([1, 2, 3, 4]);
    expect(me.rank).toBe(3);
    const results = await store.results(gameId, 0);
    expect(results.map((r) => r.result.rank)).toEqual([1, 2, 3, 4]);
    expect(results.map((r) => r.playerId)).not.toContain(gone);
  });

  async function create2Correct(answers: [string, number][]) {
    await store.start(gameId);
    for (const [playerId, ms] of answers) {
      await openWindow(ms);
      await submit(playerId, ['b']);
    }
    await store.close(gameId, 0);
  }

  it('resets the streak of a player who does not answer', async () => {
    await create([single, single, single]);
    const ana = await join('Ana');
    await store.start(gameId);
    await openWindow();
    await submit(ana, ['b']);
    await store.close(gameId, 0);
    expect((await snapshotOf(ana)).me.streak).toBe(1);
    await store.next(gameId, 0);
    await store.close(gameId, 1);
    expect((await snapshotOf(ana)).me).toMatchObject({
      streak: 0,
      score: 1000,
      result: { correct: false, points: 0, totalScore: 1000, rank: 1, qIndex: 1 },
    });
  });
});

describe('snapshots', () => {
  it('describe the lobby', async () => {
    const ana = await join('Ana');
    const bob = await join('Bob');
    const online = { host: true, players: new Set([bob]) };
    expect(await store.hostSnapshot(gameId, online)).toMatchObject({
      gameId,
      code,
      title: 'Capitals',
      phase: 'LOBBY',
      total: 2,
      question: null,
      hostConnected: true,
      players: [
        { id: ana, nickname: 'Ana', connected: false },
        { id: bob, nickname: 'Bob', connected: true },
      ],
    });
  });

  it('do not tell the answer or its effect before the reveal', async () => {
    const [ana, bob] = [await join('Ana'), await join('Bob')];
    await store.start(gameId);
    await openWindow();
    await submit(bob, ['b']);
    await submit(ana, ['b']);
    const host = await store.hostSnapshot(gameId, offline);
    const player = await snapshotOf(bob);
    expect(JSON.stringify([host, player])).not.toContain('correct');
    expect(host).toMatchObject({ answered: 2, expected: 2, reveal: null });
    // A score that moves already would give the answer away.
    expect(player.me).toMatchObject({ score: 0, streak: 0, rank: 2, answer: ['b'], result: null });
    expect(player.top.map((p) => p.score)).toEqual([0, 0]);
    await store.close(gameId, 0);
    expect((await store.hostSnapshot(gameId, offline))?.reveal).toMatchObject({
      correctOptionIds: ['b'],
      distribution: { a: 0, b: 2, c: 0 },
    });
    expect((await snapshotOf(bob)).me).toMatchObject({ score: 1000, streak: 1, rank: 2 });
  });
});

describe('expiry', () => {
  it('renews all keys on a transition, and frees the code an hour after the end', async () => {
    const ana = await join('Ana');
    await store.start(gameId);
    await openWindow();
    await submit(ana, ['b']);
    const keys = await redis.keys(`g:{${gameId}}:*`);
    expect(keys.length).toBeGreaterThanOrEqual(7);
    await Promise.all(keys.map((key) => redis.expire(key, 60)));
    await store.close(gameId, 0);
    for (const key of await redis.keys(`g:{${gameId}}:*`)) {
      expect(await redis.ttl(key), key).toBeGreaterThan(6 * 3600 - 10);
    }
    expect(await redis.ttl(`room:${code}`)).toBeGreaterThan(6 * 3600 - 10);
    await store.end(gameId);
    const ttl = await redis.ttl(`room:${code}`);
    expect(ttl).toBeGreaterThan(3500);
    expect(ttl).toBeLessThanOrEqual(3600);
  });
});

describe('a question number far out of range', () => {
  // The work must not grow with the number: a host could stop both replicas with one message.
  it.each(['close', 'next'] as const)('costs nothing in %s', async (step) => {
    const connection = createRedis(TEST_REDIS_URL, undefined, pino({ level: 'silent' }));
    const games = createGameStore(connection, { group });
    const gameId = randomBytes(12).toString('hex');
    await games.create({ gameId, hostId: 'h', quizId: 'q', quiz: { title: 'T', questions: [] } });
    const startedAt = Date.now();
    expect(await games[step](gameId, 1_000_000)).toEqual({ changed: false });
    expect(Date.now() - startedAt).toBeLessThan(300);
    await connection.quit();
  });
});

describe('a finished game', () => {
  /** Ana answers both questions, Bob none, Cem joins late, Dan is removed. */
  async function play() {
    const [ana, bob, dan] = [await join('Ana'), await join('Bob'), await join('Dan')];
    await store.start(gameId);
    await openWindow(1234);
    await submit(ana, ['b']);
    await submit(dan, ['b']);
    const cem = await join('Cem');
    await store.close(gameId, 0);
    await store.kick(gameId, dan);
    await store.next(gameId, 0);
    await openWindow(2000);
    await submit(ana, ['a'], 1);
    await submit(cem, ['c', 'a'], 1);
    await store.close(gameId, 1);
    return { ana, bob, cem };
  }
  const answersKey = (qIndex: number) => `g:{${gameId}}:a:${qIndex}`;
  const ttls = async () =>
    Promise.all((await redis.keys(`g:{${gameId}}:*`)).map((key) => redis.ttl(key)));

  it('is available only once it has ended', async () => {
    await play();
    expect(await store.finished(gameId)).toBeNull();
    expect(await store.finished('f'.repeat(24))).toBeNull();
  });

  it('has every player by rank, with their answers', async () => {
    const { ana, bob, cem } = await play();
    time += 5000;
    const endedAt = time;
    await store.end(gameId);
    const game = await store.finished(gameId);
    expect(game?.state).toMatchObject({ startedAt: START, endedAt, qIndex: 1, playerCount: 3 });
    expect(game?.quiz.questions).toHaveLength(2);
    const right = { optionIds: ['b'], correct: true, points: 969, responseMs: 1234 };
    expect(game?.players).toEqual([
      {
        id: ana,
        nickname: 'Ana',
        fromQ: 0,
        score: 969,
        answers: [right, { optionIds: ['a'], correct: false, points: 0, responseMs: 2000 }],
      },
      {
        id: cem,
        nickname: 'Cem',
        fromQ: 1,
        score: 950,
        answers: [null, { optionIds: ['a', 'c'], correct: true, points: 950, responseMs: 2000 }],
      },
      { id: bob, nickname: 'Bob', fromQ: 0, score: 0, answers: [null, null] },
    ]);
  });

  it('accepts answers without a time, written by the version before', async () => {
    const { ana } = await play();
    const answer = JSON.parse((await redis.hget(answersKey(0), ana)) ?? '') as object;
    await redis.hset(answersKey(0), ana, JSON.stringify({ ...answer, responseMs: undefined }));
    await store.end(gameId);
    const player = (await store.finished(gameId))?.players[0];
    expect(player?.answers[0]).toMatchObject({ points: 969, responseMs: null });
  });

  it('is kept for a week until it is saved, and an hour after that', async () => {
    const { ana } = await play();
    expect((await store.activeGames()).running).toContain(gameId);
    await store.end(gameId);
    const ended = await store.activeGames();
    expect(ended.unsaved).toContain(gameId);
    expect(ended.running).not.toContain(gameId);
    for (const ttl of await ttls()) expect(ttl).toBeGreaterThan(7 * 86_400 - 10);

    await store.markSaved(gameId);
    const { running, unsaved } = await store.activeGames();
    expect([...running, ...unsaved]).not.toContain(gameId);
    const left = await ttls();
    expect(left.length).toBeGreaterThanOrEqual(9);
    for (const ttl of left) {
      expect(ttl).toBeGreaterThan(3500);
      expect(ttl).toBeLessThanOrEqual(3600);
    }
    expect((await store.state(gameId))?.saved).toBe(true);
    expect((await snapshotOf(ana)).podium?.[0]?.nickname).toBe('Ana');
  });

  it('is not listed again when the host ends it once more after saving', async () => {
    await play();
    await store.end(gameId);
    await store.markSaved(gameId);
    await store.end(gameId);
    expect((await store.activeGames()).unsaved).not.toContain(gameId);
  });

  it('is listed even when it was created before there was a list', async () => {
    await play();
    await redis.srem(`${group}:games:active`, gameId);
    await store.end(gameId);
    expect((await store.activeGames()).unsaved).toContain(gameId);
  });

  it('leaves nothing behind when it expires before it is marked', async () => {
    await play();
    await redis.del(await redis.keys(`g:{${gameId}}:*`));
    await store.markSaved(gameId);
    expect(await redis.keys(`g:{${gameId}}:*`)).toEqual([]);
  });

  it('is forgotten when it has expired', async () => {
    await redis.del(await redis.keys(`g:{${gameId}}:*`));
    const { running, unsaved } = await store.activeGames();
    expect([...running, ...unsaved]).not.toContain(gameId);
    expect(await redis.sismember(`${group}:games:active`, gameId)).toBe(0);
  });
});
