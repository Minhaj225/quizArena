import { Types } from 'mongoose';
import type { GameStore } from '../game/gameStore.js';
import { buildResults } from '../game/results.js';
import type { Logger } from '../logger.js';
import { GameSessionModel } from '../models/gameSession.js';
import { PlayerResultModel } from '../models/playerResult.js';

const DUPLICATE_KEY = 11000;

/** Lets a write pass whose only problem is that an earlier run has stored the same already. */
function ignoreDuplicates(err: unknown): void {
  const { code, writeErrors } = err as { code?: number; writeErrors?: { code?: number }[] };
  const codes = writeErrors?.length ? writeErrors.map((e) => e.code) : [code];
  if (codes.every((c) => c === DUPLICATE_KEY)) return;
  if (!writeErrors?.length) throw err;
  // The original has the refused documents in it, and would take the nicknames into the log.
  throw new Error(`${(err as Error).message} (write errors: ${[...new Set(codes)].join()})`);
}

/**
 * Moves a finished game from Redis to MongoDB. May run any number of times, also at once: a crash
 * after any step leaves the game on the list of unsaved games, and the next run completes it.
 */
export function createSaveGame(deps: {
  store: GameStore;
  logger: Logger;
  /** Runs after the data is in MongoDB and before the game counts as saved. */
  onSaved: (gameId: string) => Promise<void>;
}): (gameId: string) => Promise<void> {
  const { store, logger, onSaved } = deps;

  return async function saveGame(gameId) {
    const game = await store.finished(gameId);
    if (!game) {
      const gone =
        !(await store.state(gameId)) && !(await GameSessionModel.exists({ _id: gameId }));
      if (gone) logger.error({ gameId }, 'game was lost before it could be saved');
      return;
    }
    if (game.state.qIndex < 0) {
      // It ended in the lobby, so there is nothing to show.
      await store.markSaved(gameId);
      return;
    }
    const { session, players } = buildResults(game);
    // The players first: whoever finds a session can rely on all of its players being there.
    const documents = players.map((player) => ({
      ...player,
      gameId: new Types.ObjectId(player.gameId),
    }));
    // `lean` stores them as they are. Checking up to 30,000 answers one by one takes Mongoose
    // seconds, in which this replica would serve no other game.
    await PlayerResultModel.insertMany(documents, { ordered: false, lean: true }).catch(
      ignoreDuplicates,
    );
    const { _id, ...fields } = session;
    await GameSessionModel.updateOne({ _id }, { $setOnInsert: fields }, { upsert: true }).catch(
      ignoreDuplicates,
    );
    await onSaved(gameId);
    await store.markSaved(gameId);
    logger.info({ gameId, players: players.length }, 'game saved');
  };
}
