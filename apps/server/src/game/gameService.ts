import { createHash, randomBytes } from 'node:crypto';
import {
  ErrorCode,
  type GameEvents,
  type HostRole,
  type HostServerToClientEvents,
  type HostSnapshot,
  type JoinPayload,
  type PlayerSnapshot,
  type PlayServerToClientEvents,
  type RejoinPayload,
} from '@quizarena/shared';
import type { Logger } from '../logger.js';
import type { GameStore, Online, Outcome } from './gameStore.js';
import { normaliseNickname } from './nickname.js';
import { throttleByKey } from './throttle.js';
import type { Timers } from './timers.js';

const UPDATE_EVERY_MS = 250;
/** Shown while a replica does not answer, until the next lobby update knows better. */
const ASSUMED_ONLINE: Online = { host: true, players: { has: () => true } };

type Send<Events> = <E extends keyof Events & string>(
  id: string,
  event: E,
  payload: Events[E] extends (payload: infer P) => void ? P : never,
) => void;

/** Reaches the clients of a game on every replica. */
export type Broadcaster = {
  /** Players, host control and projector. */
  toGame: Send<GameEvents>;
  toHosts: Send<HostServerToClientEvents>;
  toPlayers: Send<PlayServerToClientEvents>;
  toPlayer: Send<PlayServerToClientEvents>;
  /** Stops sending the game to this player. */
  removePlayer: (gameId: string, playerId: string) => void;
  /** Asks all replicas. Rejects after a moment when one of them does not answer. */
  online: (gameId: string) => Promise<Online>;
  hostOnline: (gameId: string) => Promise<boolean>;
};

const MESSAGES: Partial<Record<ErrorCode, string>> = {
  NOT_FOUND: 'Game not found',
  ROOM_LOCKED: 'The host has locked this room',
  ROOM_FULL: 'This game is full',
  NICKNAME_TAKEN: 'Someone already uses this nickname',
  NICKNAME_REJECTED: 'Pick another nickname, 2 to 20 characters',
  WINDOW_CLOSED: "Time's up",
  NOT_STARTED: 'Wait for the next question',
  KICKED: 'You were removed by the host',
};

/** A refusal that the client gets to see. */
export class GameError extends Error {
  constructor(
    readonly code: ErrorCode,
    message = MESSAGES[code] ?? 'Invalid request',
  ) {
    super(message);
  }
}

export type GameService = ReturnType<typeof createGameService>;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function createGameService(deps: {
  store: GameStore;
  timers: Timers;
  out: Broadcaster;
  logger: Logger;
  /** Orders the save of a game that is over. */
  gameEnded: (gameId: string) => Promise<void>;
}) {
  const { store, timers, out, logger, gameEnded } = deps;

  /** For updates that nobody waits for. */
  const inBackground = (what: string, task: (gameId: string) => Promise<void>) =>
    throttleByKey(UPDATE_EVERY_MS, (gameId) => {
      const attempt = (left: number): Promise<void> =>
        task(gameId).catch((err: unknown) => {
          logger.warn({ err, gameId }, `${what} failed`);
          return left > 0 ? attempt(left - 1) : undefined;
        });
      void attempt(3);
    });

  const lobbyChanged = inBackground('lobby update', async (gameId) => {
    const snapshot = await store.hostSnapshot(gameId, await out.online(gameId));
    if (!snapshot) return;
    const { players, playerCount: count, locked, hostConnected } = snapshot;
    out.toHosts(gameId, 'lobby:update', { players, count, locked, hostConnected });
    out.toPlayers(gameId, 'lobby:update', { count, locked, hostConnected });
  });

  const progressChanged = inBackground('progress update', async (gameId) => {
    const state = await store.state(gameId);
    if (state?.phase !== 'QUESTION') return;
    const { qIndex, answered, expected: total } = state;
    out.toHosts(gameId, 'question:progress', { qIndex, answered, total });
  });

  /**
   * Tells everyone where the game is. Also called when nothing changed: a repeated click or job
   * then repairs what a crashed replica did not get to send. Clients ignore repeats.
   */
  async function announce(gameId: string): Promise<void> {
    const snapshot = await store.hostSnapshot(gameId, ASSUMED_ONLINE);
    if (!snapshot) return;
    const { phase, qIndex, question, reveal, top, podium, serverNow } = snapshot;
    const { answered, expected: total } = snapshot;
    if (phase === 'QUESTION' && question) {
      out.toGame(gameId, 'question:show', { ...question, serverNow });
    } else if (phase === 'REVEAL' && reveal) {
      out.toGame(gameId, 'question:reveal', reveal);
      // Progress updates stop with the question, so the last answers may not have been counted.
      out.toHosts(gameId, 'question:progress', { qIndex, answered, total });
      out.toGame(gameId, 'leaderboard:update', { qIndex, top, revealAt: reveal.revealAt });
      for (const { playerId, result } of await store.results(gameId, qIndex)) {
        out.toPlayer(playerId, 'player:result', result);
      }
    } else if (phase === 'ENDED') {
      out.toGame(gameId, 'game:ended', { gameId, podium: podium ?? [] });
    }
  }

  async function ensureTimer(gameId: string): Promise<void> {
    const state = await store.state(gameId);
    if (state?.phase !== 'QUESTION') return;
    // One ms more, because an answer at exactly endsAt still counts.
    await timers.schedule(gameId, state.qIndex, state.endsAt + 1 - Date.now());
  }

  /** Makes a game readable in the production logs, across replicas. */
  async function logStep(gameId: string, { changed }: Outcome): Promise<void> {
    const state = changed ? await store.state(gameId) : null;
    if (!state) return;
    const { phase, qIndex, answered, playerCount: players } = state;
    logger.info({ gameId, phase, qIndex, answered, players }, 'game step');
  }

  async function saveIfOver(gameId: string): Promise<void> {
    const state = await store.state(gameId);
    if (state?.phase !== 'ENDED' || state.saved) return;
    await gameEnded(gameId).catch((err: unknown) => {
      // The podium is already up, and the regular search for unsaved games will find this one.
      logger.warn({ err, gameId }, 'the save could not be ordered');
    });
  }

  async function afterTransition(gameId: string, outcome: Outcome): Promise<void> {
    await logStep(gameId, outcome);
    await ensureTimer(gameId);
    await announce(gameId);
    await saveIfOver(gameId);
  }

  return {
    async join({ code, nickname: raw, clientMsgId }: JoinPayload) {
      const name = normaliseNickname(raw);
      if (!name.ok) throw new GameError(name.code);
      const room = await store.findRoom(code);
      if (!room) throw new GameError(ErrorCode.NOT_FOUND);
      const rejoinToken = randomBytes(32).toString('base64url');
      const joined = await store.join({
        gameId: room.gameId,
        nickname: name.nickname,
        tokenHash: hashToken(rejoinToken),
        clientMsgId,
      });
      if (!joined.ok) throw new GameError(joined.code);
      return { gameId: room.gameId, playerId: joined.playerId, rejoinToken };
    },

    /** Checks the token and returns the game id. */
    async rejoin({ code, playerId, rejoinToken }: RejoinPayload): Promise<string> {
      const room = await store.findRoom(code);
      if (!room) throw new GameError(ErrorCode.NOT_FOUND);
      const { gameId } = room;
      const tokenHash = hashToken(rejoinToken);
      const seat = await store.checkSeat({ gameId, playerId, tokenHash });
      if (seat !== 'OK') throw new GameError(seat);
      return gameId;
    },

    /** Call after a player's socket has joined its rooms, so that no event falls in between. */
    async enter(gameId: string, playerId: string): Promise<PlayerSnapshot> {
      await ensureTimer(gameId);
      const snapshot = await store.playerSnapshot(
        gameId,
        playerId,
        await out.hostOnline(gameId).catch(() => ASSUMED_ONLINE.host),
      );
      if (!snapshot) throw new GameError(ErrorCode.NOT_FOUND);
      lobbyChanged(gameId);
      return snapshot;
    },

    /** Someone else's game looks exactly like a missing one. */
    async authorise(gameId: string, hostId: string): Promise<void> {
      const state = await store.state(gameId);
      if (state?.hostId !== hostId) throw new GameError(ErrorCode.NOT_FOUND);
    },

    /** Call after the host's socket has joined its rooms. */
    async attach(gameId: string, role: HostRole): Promise<HostSnapshot> {
      await ensureTimer(gameId);
      if (role === 'control') await announce(gameId);
      const online = await out.online(gameId).catch(() => ASSUMED_ONLINE);
      const snapshot = await store.hostSnapshot(gameId, online);
      if (!snapshot) throw new GameError(ErrorCode.NOT_FOUND);
      lobbyChanged(gameId);
      return snapshot;
    },

    /** A player or host connected or disconnected. */
    presenceChanged: lobbyChanged,

    async submit(p: {
      gameId: string;
      playerId: string;
      qIndex: number;
      optionIds: string[];
    }): Promise<{ accepted: true; duplicate?: true }> {
      const result = await store.submit(p);
      if (!result.ok) throw new GameError(result.code);
      if (result.duplicate) return { accepted: true, duplicate: true };
      progressChanged(p.gameId);
      if (result.allAnswered) await timers.closeNow(p.gameId, p.qIndex);
      return { accepted: true };
    },

    async lock(gameId: string, locked: boolean): Promise<void> {
      await store.setLocked(gameId, locked);
      lobbyChanged(gameId);
    },

    async kick(gameId: string, playerId: string): Promise<void> {
      const { changed, allAnswered } = await store.kick(gameId, playerId);
      if (!changed) return;
      out.toPlayer(playerId, 'player:kicked', {});
      out.removePlayer(gameId, playerId);
      lobbyChanged(gameId);
      progressChanged(gameId);
      if (!allAnswered) return;
      const state = await store.state(gameId);
      if (state) await timers.closeNow(gameId, state.qIndex);
    },

    async start(gameId: string): Promise<void> {
      const { reason, changed } = await store.start(gameId);
      if (reason) throw new GameError(ErrorCode.CONFLICT, 'Wait until someone has joined');
      await afterTransition(gameId, { changed });
    },

    /** The host skips the rest of the time. Takes the same path as the timer. */
    closeQuestion: (gameId: string, qIndex: number): Promise<void> =>
      timers.closeNow(gameId, qIndex),

    async next(gameId: string, qIndex: number): Promise<void> {
      await afterTransition(gameId, await store.next(gameId, qIndex));
    },

    async end(gameId: string): Promise<void> {
      const state = await store.state(gameId);
      let closed: Outcome = { changed: false };
      if (state?.phase === 'QUESTION') closed = await store.close(gameId, state.qIndex);
      // Otherwise the final score would contain points that nobody saw.
      if (closed.changed) await announce(gameId);
      await logStep(gameId, await store.end(gameId));
      await announce(gameId);
      await saveIfOver(gameId);
    },

    /** The time of a question is up. */
    async onDue(gameId: string, qIndex: number): Promise<void> {
      await logStep(gameId, await store.close(gameId, qIndex));
      const state = await store.state(gameId);
      if (state?.phase === 'REVEAL' && state.qIndex === qIndex) await announce(gameId);
    },
  };
}
