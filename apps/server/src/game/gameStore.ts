import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import {
  ErrorCode,
  GAME_LIMITS,
  pointsOf,
  type GamePhase,
  type HostSnapshot,
  type PlayerResult,
  type PlayerSnapshot,
  type Question,
  type RankedPlayer,
} from '@quizarena/shared';
import type { Redis } from 'ioredis';
import {
  activeGamesKey,
  ENDED_ROOM_TTL_SEC,
  GAME_TTL_SEC,
  gameKeys,
  roomKey,
  SAVED_TTL_SEC,
  UNSAVED_TTL_SEC,
} from './keys.js';
import { nicknameKey } from './nickname.js';
import { SCRIPTS, type ScriptName } from './scripts.js';

export type GameQuiz = { title: string; questions: Question[] };

export type GameState = {
  gameId: string;
  hostId: string;
  quizId: string;
  code: string;
  title: string;
  phase: GamePhase;
  /** -1 in the lobby. */
  qIndex: number;
  total: number;
  startsAt: number;
  endsAt: number;
  revealAt: number;
  /** When the first question was asked; 0 before that. */
  startedAt: number;
  endedAt: number;
  /** The results are in MongoDB. */
  saved: boolean;
  locked: boolean;
  playerCount: number;
  answered: number;
  expected: number;
};

/** Who has an open connection, on any replica. */
export type Online = { host: boolean; players: Pick<Set<string>, 'has'> };
/** False: it had happened already, or no longer applies. */
export type Outcome = { changed: boolean };

type PlayerRecord = {
  nickname: string;
  tokenHash: string;
  kicked: boolean;
  /** The first question this player may answer. */
  fromQ: number;
  streak: number;
};
type AnswerRecord = {
  optionIds: string;
  /** Missing in answers from before Phase 4. */
  responseMs?: number;
  correct: boolean;
  points: number;
  streakBefore: number;
};

export type FinishedAnswer = {
  optionIds: string[];
  correct: boolean;
  points: number;
  responseMs: number | null;
};
export type FinishedPlayer = {
  id: string;
  nickname: string;
  /** The first question this player could answer. */
  fromQ: number;
  score: number;
  /** One per asked question; null: no answer. */
  answers: (FinishedAnswer | null)[];
};
/** Everything worth keeping of a game that has ended. */
export type FinishedGame = {
  state: GameState;
  quiz: GameQuiz;
  /** Without removed players, best rank first. */
  players: FinishedPlayer[];
};

export type GameStore = ReturnType<typeof createGameStore>;

const parse = <T>(json: string | null | undefined): T | null =>
  json ? (JSON.parse(json) as T) : null;
/** The form in which the scripts compare answers. */
const joined = (optionIds: string[]) => [...optionIds].sort().join(',');

function toState(gameId: string, h: Record<string, string>): GameState | null {
  if (!h.phase) return null;
  const number = (field: string) => Number(h[field] ?? 0);
  return {
    gameId,
    hostId: h.hostId ?? '',
    quizId: h.quizId ?? '',
    code: h.code ?? '',
    title: h.title ?? '',
    phase: h.phase as GamePhase,
    qIndex: number('qIndex'),
    total: number('total'),
    startsAt: number('startsAt'),
    endsAt: number('endsAt'),
    revealAt: number('revealAt'),
    startedAt: number('startedAt'),
    endedAt: number('endedAt'),
    saved: h.saved === '1',
    locked: h.locked === '1',
    playerCount: number('playerCount'),
    answered: number('answered'),
    expected: number('expected'),
  };
}

/**
 * `now` replaces the clock of the Redis server, for tests of exact moments. Stores with the same
 * `group` share the list of active games.
 */
export function createGameStore(redis: Redis, opts: { now?: () => number; group?: string } = {}) {
  const activeKey = activeGamesKey(opts.group);
  for (const [name, lua] of Object.entries(SCRIPTS)) {
    redis.defineCommand(`game:${name}`, { lua });
  }
  type Command = (keyCount: number, ...args: (string | number)[]) => Promise<unknown>;
  const commands = redis as unknown as Record<string, Command>;

  function run(name: ScriptName, keys: string[], ...args: (string | number)[]): Promise<unknown> {
    const command = commands[`game:${name}`] as Command;
    return command.call(redis, keys.length, ...keys, opts.now?.() ?? '', ...args);
  }

  /** Every key of a game that has reached question `qIndex`, for renewing them. */
  function allKeys(gameId: string, qIndex: number): string[] {
    const keys = gameKeys(gameId);
    const perQuestion = Array.from({ length: qIndex + 1 }, (_, i) => [
      keys.answers(i),
      keys.distribution(i),
    ]);
    const { state, quiz, players, nicks, board, shownBoard } = keys;
    return [state, quiz, players, nicks, board, shownBoard, ...perQuestion.flat()];
  }

  async function readState(gameId: string): Promise<GameState | null> {
    return toState(gameId, await redis.hgetall(gameKeys(gameId).state));
  }

  /**
   * The scripts check this again. Asked first because they get a list of keys that is as long as
   * the number is high, and the number comes from a client.
   */
  async function isCurrent(gameId: string, qIndex: number): Promise<boolean> {
    return (await redis.hget(gameKeys(gameId).state, 'qIndex')) === String(qIndex);
  }

  async function readQuiz(gameId: string): Promise<GameQuiz | null> {
    return parse<GameQuiz>(await redis.get(gameKeys(gameId).quiz));
  }

  async function ask(
    gameId: string,
    from: 'LOBBY' | 'REVEAL',
    fromIndex: number,
    question: Question,
  ): Promise<number> {
    const { type, correctOptionIds, options, points, timeLimitSec } = question;
    const result = await run(
      'ask',
      allKeys(gameId, fromIndex),
      from,
      fromIndex,
      joined(correctOptionIds),
      options.map((option) => option.id).join(','),
      type,
      points,
      timeLimitSec * 1000,
      GAME_LIMITS.countdownMs,
      GAME_TTL_SEC,
    );
    if (result === 1) await renewRoom(gameId);
    return Number(result);
  }

  async function renewRoom(gameId: string, ttlSec = GAME_TTL_SEC): Promise<void> {
    const code = await redis.hget(gameKeys(gameId).state, 'code');
    if (code) await redis.expire(roomKey(code), ttlSec);
  }

  async function finish(gameId: string, qIndex: number, onlyFrom: number | ''): Promise<Outcome> {
    // Listed before it ends: a crash in between must not leave an ended game that nobody can find.
    await redis.sadd(activeKey, gameId);
    const changed = (await run('end', allKeys(gameId, qIndex), onlyFrom, UNSAVED_TTL_SEC)) === 1;
    if (changed) await renewRoom(gameId, ENDED_ROOM_TTL_SEC);
    return { changed };
  }

  /** `flat` is a ZREVRANGE … WITHSCORES reply. */
  async function named(gameId: string, flat: string[]): Promise<RankedPlayer[]> {
    const ids = flat.filter((_, i) => i % 2 === 0);
    if (ids.length === 0) return [];
    const records = await redis.hmget(gameKeys(gameId).players, ...ids);
    return ids.map((_, i) => ({
      rank: i + 1,
      nickname: parse<PlayerRecord>(records[i])?.nickname ?? '',
      score: pointsOf(Number(flat[i * 2 + 1])),
    }));
  }

  /** The part of a snapshot that hosts and players share, and the state it was made from. */
  async function readShared(gameId: string, hostConnected: boolean) {
    const keys = gameKeys(gameId);
    let qIndex = Number((await redis.hget(keys.state, 'qIndex')) ?? -1);
    for (;;) {
      const replies = await redis
        .multi()
        .hgetall(keys.state)
        .hgetall(keys.distribution(qIndex))
        .zrevrange(keys.shownBoard, 0, GAME_LIMITS.top - 1, 'WITHSCORES')
        .time()
        .exec();
      const [hash, counts, board, time] = (replies ?? []).map(([, reply]) => reply) as [
        Record<string, string>,
        Record<string, string>,
        string[],
        [string, string],
      ];
      const state = toState(gameId, hash);
      const quiz = state && (await readQuiz(gameId));
      if (!state || !quiz) return null;
      if (state.qIndex !== qIndex) {
        // The game moved on between the two reads.
        qIndex = state.qIndex;
        continue;
      }
      const { phase, total, startsAt, endsAt, revealAt } = state;
      const question = phase === 'QUESTION' || phase === 'REVEAL' ? quiz.questions[qIndex] : null;
      const top = await named(gameId, board);
      const snapshot = {
        gameId,
        code: state.code,
        title: state.title,
        phase,
        qIndex,
        total,
        locked: state.locked,
        hostConnected,
        playerCount: state.playerCount,
        question: question
          ? {
              qIndex,
              total,
              type: question.type,
              text: question.text,
              options: question.options.map(({ id, text }) => ({ id, text })),
              points: question.points,
              startsAt,
              endsAt,
            }
          : null,
        reveal:
          question && phase === 'REVEAL'
            ? {
                qIndex,
                correctOptionIds: question.correctOptionIds,
                distribution: Object.fromEntries(
                  question.options.map(({ id }) => [id, Number(counts[id] ?? 0)]),
                ),
                revealAt,
              }
            : null,
        top,
        podium: phase === 'ENDED' ? top.slice(0, GAME_LIMITS.podium) : null,
        serverNow: opts.now?.() ?? Number(time[0]) * 1000 + Math.floor(Number(time[1]) / 1000),
      };
      return { state, snapshot };
    }
  }

  return {
    state: readState,

    /** Returns the room code. */
    async create(game: {
      gameId: string;
      hostId: string;
      quizId: string;
      quiz: GameQuiz;
    }): Promise<string> {
      const { gameId, hostId, quizId, quiz } = game;
      const keys = gameKeys(gameId);
      let code: string;
      do code = String(randomInt(1_000_000)).padStart(6, '0');
      while (!(await redis.set(roomKey(code), gameId, 'EX', GAME_TTL_SEC, 'NX')));
      const { title, questions } = quiz;
      await redis
        .multi()
        .set(keys.quiz, JSON.stringify({ title, questions }), 'EX', GAME_TTL_SEC)
        .hset(keys.state, {
          ...{ phase: 'LOBBY', qIndex: -1, total: questions.length, locked: 0, playerCount: 0 },
          ...{ hostId, quizId, code, title },
        })
        .expire(keys.state, GAME_TTL_SEC)
        .exec();
      // After the game itself, because activeGames() forgets ids without a game.
      await redis.sadd(activeKey, gameId);
      return code;
    },

    async findRoom(
      code: string,
    ): Promise<{ gameId: string; phase: GamePhase; locked: boolean } | null> {
      const gameId = await redis.get(roomKey(code));
      const state = gameId ? await readState(gameId) : null;
      return state && { gameId: state.gameId, phase: state.phase, locked: state.locked };
    },

    async join(p: {
      gameId: string;
      nickname: string;
      tokenHash: string;
      clientMsgId: string;
    }): Promise<{ ok: true; playerId: string } | { ok: false; code: ErrorCode }> {
      const { state, players, nicks, board, shownBoard } = gameKeys(p.gameId);
      const [result, playerId] = (await run(
        'join',
        [state, players, nicks, board, shownBoard],
        p.nickname,
        nicknameKey(p.nickname),
        p.tokenHash,
        p.clientMsgId,
        randomBytes(6).toString('hex'),
        GAME_LIMITS.players,
        GAME_TTL_SEC,
      )) as [string, string];
      return result === 'OK' ? { ok: true, playerId } : { ok: false, code: result as ErrorCode };
    },

    async checkSeat(p: {
      gameId: string;
      playerId: string;
      tokenHash: string;
    }): Promise<'OK' | 'KICKED' | 'NOT_FOUND'> {
      const player = parse<PlayerRecord>(await redis.hget(gameKeys(p.gameId).players, p.playerId));
      if (!player) return 'NOT_FOUND';
      const [expected, given] = [Buffer.from(player.tokenHash), Buffer.from(p.tokenHash)];
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
        return 'NOT_FOUND';
      }
      return player.kicked ? 'KICKED' : 'OK';
    },

    async setLocked(gameId: string, locked: boolean): Promise<void> {
      await run('lock', [gameKeys(gameId).state], locked ? 1 : 0);
    },

    async kick(
      gameId: string,
      playerId: string,
    ): Promise<{ changed: boolean; allAnswered: boolean }> {
      const keys = gameKeys(gameId);
      const { qIndex } = (await readState(gameId)) ?? { qIndex: 0 };
      const [changed, allAnswered] = (await run(
        'kick',
        [keys.state, keys.players, keys.board, keys.shownBoard, keys.answers(qIndex)],
        playerId,
      )) as [number, number];
      return { changed: changed === 1, allAnswered: allAnswered === 1 };
    },

    async start(gameId: string): Promise<Outcome & { reason?: 'NO_PLAYERS' }> {
      const question = (await readQuiz(gameId))?.questions[0];
      if (!question) return { changed: false };
      const result = await ask(gameId, 'LOBBY', -1, question);
      return result === -1 ? { changed: false, reason: 'NO_PLAYERS' } : { changed: result === 1 };
    },

    async submit(p: {
      gameId: string;
      playerId: string;
      qIndex: number;
      optionIds: string[];
    }): Promise<
      | { ok: true; duplicate: boolean; answered: number; expected: number; allAnswered: boolean }
      | { ok: false; code: ErrorCode }
    > {
      const keys = gameKeys(p.gameId);
      // The script splits at commas, so an id that contains one would slip through as two.
      if (p.optionIds.some((id) => id.includes(','))) {
        return { ok: false, code: ErrorCode.BAD_REQUEST };
      }
      const [result, duplicate, answered, expected] = (await run(
        'submit',
        [keys.state, keys.players, keys.board, keys.answers(p.qIndex), keys.distribution(p.qIndex)],
        p.playerId,
        p.qIndex,
        joined(p.optionIds),
        GAME_TTL_SEC,
      )) as [string, number, number, number];
      if (result !== 'OK') return { ok: false, code: result as ErrorCode };
      return {
        ok: true,
        duplicate: duplicate === 1,
        answered,
        expected,
        allAnswered: answered >= expected,
      };
    },

    /** QUESTION(qIndex) → REVEAL(qIndex) */
    async close(gameId: string, qIndex: number): Promise<Outcome> {
      if (!(await isCurrent(gameId, qIndex))) return { changed: false };
      const { state, players, board, shownBoard, answers } = gameKeys(gameId);
      const keys = [state, players, board, shownBoard, answers(qIndex)];
      const result = await run(
        'close',
        [...keys, ...allKeys(gameId, qIndex)],
        qIndex,
        GAME_TTL_SEC,
      );
      if (result === 1) await renewRoom(gameId);
      return { changed: result === 1 };
    },

    /** REVEAL(qIndex) → QUESTION(qIndex + 1), or ENDED after the last question */
    async next(gameId: string, qIndex: number): Promise<Outcome> {
      if (!(await isCurrent(gameId, qIndex))) return { changed: false };
      const quiz = await readQuiz(gameId);
      if (!quiz) return { changed: false };
      const question = quiz.questions[qIndex + 1];
      if (!question) return finish(gameId, qIndex, qIndex);
      return { changed: (await ask(gameId, 'REVEAL', qIndex, question)) === 1 };
    },

    /** LOBBY or REVEAL → ENDED. A running question has to be closed first. */
    async end(gameId: string): Promise<Outcome> {
      const state = await readState(gameId);
      return state ? finish(gameId, state.qIndex, '') : { changed: false };
    },

    /** Null while the game is running, or when it is gone. */
    async finished(gameId: string): Promise<FinishedGame | null> {
      const keys = gameKeys(gameId);
      const [state, quiz] = await Promise.all([readState(gameId), readQuiz(gameId)]);
      if (state?.phase !== 'ENDED' || !quiz) return null;
      const asked = Array.from({ length: state.qIndex + 1 }, (_, qIndex) => qIndex);
      const [players, board, ...answers] = await Promise.all([
        redis.hgetall(keys.players),
        redis.zrevrange(keys.board, 0, -1, 'WITHSCORES'),
        ...asked.map((qIndex) => redis.hgetall(keys.answers(qIndex))),
      ]);
      const ranked: FinishedPlayer[] = [];
      for (let i = 0; i < board.length; i += 2) {
        const id = board[i] as string;
        const player = parse<PlayerRecord>(players[id]);
        if (!player) continue;
        ranked.push({
          id,
          nickname: player.nickname,
          fromQ: player.fromQ,
          score: pointsOf(Number(board[i + 1])),
          answers: answers.map((ofQuestion) => {
            const answer = parse<AnswerRecord>(ofQuestion[id]);
            if (!answer) return null;
            const { optionIds, correct, points, responseMs = null } = answer;
            return { optionIds: optionIds.split(','), correct, points, responseMs };
          }),
        });
      }
      return { state, quiz, players: ranked };
    },

    /** The results are in MongoDB, so Redis can let go of the game soon. */
    async markSaved(gameId: string): Promise<void> {
      const { qIndex } = (await readState(gameId)) ?? { qIndex: -1 };
      await run('saved', allKeys(gameId, qIndex), SAVED_TTL_SEC);
      await redis.srem(activeKey, gameId);
    },

    /**
     * Puts an ended game on the list of unsaved games. It is there already, unless the version
     * before Phase 4 ended it.
     */
    async listUnsaved(gameId: string): Promise<void> {
      await redis.sadd(activeKey, gameId);
    },

    /** Also forgets games that have expired or are saved. */
    async activeGames(): Promise<{ running: string[]; unsaved: string[] }> {
      const running: string[] = [];
      const unsaved: string[] = [];
      const over: string[] = [];
      const states = (await redis.smembers(activeKey)).map(async (gameId) => {
        const [phase, saved] = await redis.hmget(gameKeys(gameId).state, 'phase', 'saved');
        if (!phase || saved) over.push(gameId);
        else (phase === 'ENDED' ? unsaved : running).push(gameId);
      });
      await Promise.all(states);
      if (over.length > 0) await redis.srem(activeKey, ...over);
      return { running, unsaved };
    },

    /** What each player got for a closed question, best rank first. */
    async results(
      gameId: string,
      qIndex: number,
    ): Promise<{ playerId: string; result: PlayerResult }[]> {
      const keys = gameKeys(gameId);
      const [players, answers, board] = await Promise.all([
        redis.hgetall(keys.players),
        redis.hgetall(keys.answers(qIndex)),
        redis.zrevrange(keys.shownBoard, 0, -1, 'WITHSCORES'),
      ]);
      const results: { playerId: string; result: PlayerResult }[] = [];
      for (let i = 0; i < board.length; i += 2) {
        const playerId = board[i] as string;
        const player = parse<PlayerRecord>(players[playerId]);
        if (!player || player.fromQ > qIndex) continue;
        const answer = parse<AnswerRecord>(answers[playerId]);
        results.push({
          playerId,
          result: {
            qIndex,
            correct: answer?.correct ?? false,
            points: answer?.points ?? 0,
            totalScore: pointsOf(Number(board[i + 1])),
            rank: i / 2 + 1,
            streak: player.streak,
          },
        });
      }
      return results;
    },

    async playerSnapshot(
      gameId: string,
      playerId: string,
      hostConnected: boolean,
    ): Promise<PlayerSnapshot | null> {
      const keys = gameKeys(gameId);
      const shared = await readShared(gameId, hostConnected);
      if (!shared) return null;
      const { phase, qIndex } = shared.state;
      const [rawPlayer, rawAnswer, score, rank] = await Promise.all([
        redis.hget(keys.players, playerId),
        redis.hget(keys.answers(qIndex), playerId),
        redis.zscore(keys.shownBoard, playerId),
        redis.zrevrank(keys.shownBoard, playerId),
      ]);
      const player = parse<PlayerRecord>(rawPlayer);
      if (!player) return null;
      const answer = parse<AnswerRecord>(rawAnswer);
      const totalScore = pointsOf(Number(score ?? 0));
      const place = (rank ?? 0) + 1;
      const canAnswer = player.fromQ <= qIndex;
      return {
        ...shared.snapshot,
        me: {
          id: playerId,
          nickname: player.nickname,
          score: totalScore,
          rank: place,
          // Until the reveal, a streak that moved would tell whether the answer was right.
          streak: phase === 'QUESTION' && answer ? answer.streakBefore : player.streak,
          canAnswer,
          answer: answer ? answer.optionIds.split(',') : null,
          result:
            phase === 'REVEAL' && canAnswer
              ? {
                  qIndex,
                  correct: answer?.correct ?? false,
                  points: answer?.points ?? 0,
                  totalScore,
                  rank: place,
                  streak: player.streak,
                }
              : null,
        },
      };
    },

    async hostSnapshot(gameId: string, online: Online): Promise<HostSnapshot | null> {
      const shared = await readShared(gameId, online.host);
      if (!shared) return null;
      const records = await redis.hgetall(gameKeys(gameId).players);
      const players = Object.entries(records)
        .map(([id, json]) => ({ id, ...(JSON.parse(json) as PlayerRecord) }))
        .filter((player) => !player.kicked)
        .sort((a, b) => (a.id < b.id ? 1 : -1)) // ids count down, see the join script
        .map(({ id, nickname }) => ({ id, nickname, connected: online.players.has(id) }));
      const { answered, expected } = shared.state;
      return { ...shared.snapshot, players, answered, expected };
    },
  };
}
