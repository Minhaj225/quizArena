import type { Question } from '@quizarena/shared';
import type { Redis } from 'ioredis';
import { Types } from 'mongoose';
import type { FinishedAnswer, FinishedGame, FinishedPlayer } from '../../src/game/gameStore.js';
import { gameKeys } from '../../src/game/keys.js';

const options = ['a', 'b', 'c'].map((id) => ({ id, text: `Option ${id}` }));
export const single: Question = {
  id: 'q1',
  type: 'single',
  text: 'Capital of France?',
  options,
  correctOptionIds: ['b'],
  timeLimitSec: 20,
  points: 1000,
};
export const multi: Question = { ...single, id: 'q2', type: 'multi', correctOptionIds: ['a', 'c'] };
export const third: Question = { ...single, id: 'q3', text: 'The last one?' };

export const right = (responseMs: number, points: number, optionIds = ['b']): FinishedAnswer => ({
  optionIds,
  correct: true,
  points,
  responseMs,
});
export const wrong = (responseMs: number, optionIds = ['a']): FinishedAnswer => ({
  optionIds,
  correct: false,
  points: 0,
  responseMs,
});

/**
 * Three questions, four players. Dan misses the first answer, Bob the second, and Cem joined during
 * the first question.
 */
export function finishedGame(over: Partial<FinishedGame['state']> = {}): FinishedGame {
  const players: FinishedPlayer[] = [
    {
      id: '9998-ana',
      nickname: 'Ana',
      fromQ: 0,
      score: 2020,
      answers: [right(1000, 975), right(2000, 1045, ['a', 'c']), wrong(6000)],
    },
    {
      id: '9995-cem',
      nickname: 'Cem',
      fromQ: 1,
      score: 900,
      answers: [null, right(4000, 900, ['a', 'c']), wrong(2000, ['c'])],
    },
    {
      id: '9996-dan',
      nickname: 'Dan',
      fromQ: 0,
      score: 800,
      answers: [null, wrong(5000), right(8000, 800)],
    },
    {
      id: '9997-bob',
      nickname: 'Bob',
      fromQ: 0,
      score: 750,
      answers: [wrong(3000), null, right(10_000, 750)],
    },
  ];
  return {
    state: {
      gameId: new Types.ObjectId().toString(),
      hostId: new Types.ObjectId().toString(),
      quizId: new Types.ObjectId().toString(),
      code: '123456',
      title: 'Capitals',
      phase: 'ENDED',
      qIndex: 2,
      total: 3,
      startsAt: 0,
      endsAt: 0,
      revealAt: 0,
      startedAt: Date.UTC(2026, 11, 27, 14, 0),
      endedAt: Date.UTC(2026, 11, 27, 14, 5),
      saved: false,
      locked: false,
      playerCount: players.length,
      answered: 0,
      expected: 0,
      ...over,
    },
    quiz: { title: 'Capitals', questions: [single, multi, third] },
    players,
  };
}

/** Puts a finished game into Redis as if it had been played, and returns its id. */
export async function putGame(redis: Redis, group: string, game: FinishedGame): Promise<string> {
  const { gameId, saved, locked, ...state } = game.state;
  const keys = gameKeys(gameId);
  const write = redis.pipeline();
  write.hset(keys.state, { ...state, locked: Number(locked), ...(saved ? { saved: 1 } : {}) });
  write.set(keys.quiz, JSON.stringify(game.quiz));
  write.sadd(`${group}:games:active`, gameId);
  for (const { id, nickname, fromQ, score, answers } of game.players) {
    write.hset(keys.players, id, JSON.stringify({ nickname, fromQ, kicked: false, streak: 0 }));
    write.zadd(keys.board, score * 1e9, id);
    write.zadd(keys.shownBoard, score * 1e9, id);
    answers.forEach((answer, qIndex) => {
      if (!answer) return;
      const record = { ...answer, optionIds: answer.optionIds.join(','), streakBefore: 0 };
      write.hset(keys.answers(qIndex), id, JSON.stringify(record));
    });
  }
  await write.exec();
  for (const key of await redis.keys(`g:{${gameId}}:*`)) await redis.expire(key, 600);
  return gameId;
}

/** 600 players who all answer 50 questions: the most a game can hold. */
export function hugeGame(): FinishedGame {
  const game = finishedGame({ qIndex: 49, total: 50, playerCount: 600 });
  const questions = Array.from({ length: 50 }, (_, i) => ({ ...single, id: `q${i}` }));
  const players = Array.from({ length: 600 }, (_, i) => ({
    id: `${9999 - i}-player`,
    nickname: `Player ${i}`,
    fromQ: 0,
    score: 50 * (1000 - i),
    answers: questions.map(() => right(1000 + i, 1000 - i)),
  }));
  return { ...game, quiz: { title: 'Huge', questions }, players };
}
