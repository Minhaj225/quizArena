import { pino } from 'pino';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createGameStore } from '../src/game/gameStore.js';
import { buildResults } from '../src/game/results.js';
import { createRedis } from '../src/infra/redis.js';
import { GameSessionModel } from '../src/models/gameSession.js';
import { PlayerResultModel } from '../src/models/playerResult.js';
import { createSaveGame } from '../src/results/saveGame.js';
import { finishedGame, hugeGame, putGame } from './helpers/finishedGame.js';
import { TEST_REDIS_URL } from './helpers/startInstance.js';
import { useTestDb } from './helpers/testDb.js';

useTestDb('saveGame');
const logger = pino({ level: 'silent' });
const redis = createRedis(TEST_REDIS_URL, undefined, logger);
const group = `test-save-${process.pid}`;
const store = createGameStore(redis, { group });
const onSaved = vi.fn<(gameId: string) => Promise<void>>();
const saveGame = createSaveGame({ store, logger, onSaved });

afterEach(() => {
  vi.restoreAllMocks();
  onSaved.mockReset().mockResolvedValue(undefined);
});
afterAll(async () => {
  await redis.del(`${group}:games:active`);
  redis.disconnect();
});

const put = (game = finishedGame()) => putGame(redis, group, game);
const stored = async (gameId: string) => ({
  sessions: await GameSessionModel.find({ _id: gameId }).lean(),
  players: await PlayerResultModel.find({ gameId }).sort({ rank: 1 }).lean(),
});
const isUnsaved = async (gameId: string) => (await store.activeGames()).unsaved.includes(gameId);

async function expectComplete(gameId: string) {
  const { sessions, players } = await stored(gameId);
  expect(sessions).toHaveLength(1);
  expect(sessions[0]?.questionStats).toHaveLength(3);
  expect(players.map((p) => [p.rank, p.nickname, p.finalScore])).toEqual([
    [1, 'Ana', 2020],
    [2, 'Cem', 900],
    [3, 'Dan', 800],
    [4, 'Bob', 750],
  ]);
  expect(await isUnsaved(gameId)).toBe(false);
}

describe('saveGame', () => {
  it('stores the game exactly as it was worked out', async () => {
    const game = finishedGame();
    const gameId = await put(game);
    await saveGame(gameId);
    const { sessions, players } = await stored(gameId);
    const expected = JSON.parse(JSON.stringify(buildResults(game))) as object;
    const actual = JSON.parse(JSON.stringify({ session: sessions[0], players })) as object;
    expect(actual).toMatchObject(expected);
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(gameId);
  });

  it('changes nothing when it runs again', async () => {
    const gameId = await put();
    await saveGame(gameId);
    const before = await stored(gameId);
    await saveGame(gameId);
    expect(await stored(gameId)).toEqual(before);
    await expectComplete(gameId);
  });

  it('stores one copy when five replicas run it at once', async () => {
    const gameId = await put();
    await Promise.all(Array.from({ length: 5 }, () => saveGame(gameId)));
    await expectComplete(gameId);
  });

  describe('completes on the next run after a crash', () => {
    const crash = () => Promise.reject(new Error('crash'));
    it.each([
      ['before the players are stored', () => vi.spyOn(PlayerResultModel, 'insertMany')],
      ['after the players are stored', () => vi.spyOn(GameSessionModel, 'updateOne')],
      ['after the session is stored', () => onSaved],
      ['after the report was ordered', () => vi.spyOn(store, 'markSaved')],
    ])('%s', async (_when, step) => {
      const gameId = await put();
      (step() as unknown as typeof onSaved).mockImplementationOnce(crash);
      await expect(saveGame(gameId)).rejects.toThrow('crash');
      expect(await isUnsaved(gameId)).toBe(true);
      // Never a session without all of its players.
      const half = await stored(gameId);
      if (half.sessions.length > 0) expect(half.players).toHaveLength(4);

      await saveGame(gameId);
      await expectComplete(gameId);
      expect(onSaved).toHaveBeenCalledWith(gameId);
    });

    it('after half of the players are stored', async () => {
      const game = finishedGame();
      const gameId = await put(game);
      await PlayerResultModel.insertMany(buildResults(game).players.slice(0, 2));
      await saveGame(gameId);
      await expectComplete(gameId);
    });
  });

  it('does not take another error for a duplicate', async () => {
    const gameId = await put();
    const mixed = Object.assign(new Error('disk full'), {
      code: 11000,
      writeErrors: [{ code: 11000 }, { code: 14031, err: { op: { nickname: 'Ana' } } }],
    });
    vi.spyOn(PlayerResultModel, 'insertMany').mockRejectedValueOnce(mixed);
    const error = (await saveGame(gameId).catch((err: unknown) => err)) as Error;
    expect(error.message).toContain('disk full');
    // It ends up in the log, where no player data belongs.
    expect(JSON.stringify({ ...error, cause: error.cause })).not.toContain('Ana');
    expect((await stored(gameId)).sessions).toEqual([]);
    expect(await isUnsaved(gameId)).toBe(true);
  });

  it('saves nothing for a game that ended in the lobby', async () => {
    const game = finishedGame({ qIndex: -1 });
    game.players = [];
    const gameId = await put(game);
    await saveGame(gameId);
    expect(await stored(gameId)).toEqual({ sessions: [], players: [] });
    expect(await isUnsaved(gameId)).toBe(false);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('does nothing for a game that is still running or long gone', async () => {
    const gameId = await put(finishedGame({ phase: 'REVEAL' }));
    await saveGame(gameId);
    await saveGame('f'.repeat(24));
    expect((await stored(gameId)).sessions).toEqual([]);
    expect((await store.activeGames()).running).toContain(gameId);
  });

  it('saves the largest possible game quickly, because other games wait meanwhile', async () => {
    const gameId = await put(hugeGame());
    const startedAt = Date.now();
    await saveGame(gameId);
    expect(Date.now() - startedAt).toBeLessThan(1500);
    expect(await PlayerResultModel.countDocuments({ gameId })).toBe(600);
    await redis.del(await redis.keys(`g:{${gameId}}:*`));
  }, 30_000);
});
