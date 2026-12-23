import { shareOf, type GameStatus, type Question, type QuestionStats } from '@quizarena/shared';
import type { FinishedAnswer, FinishedGame, FinishedPlayer } from './gameStore.js';

/** One document per game. Contains the quiz as it was played, because it can be edited later. */
export type GameSession = {
  _id: string;
  code: string;
  quizId: string;
  hostId: string;
  quizSnapshot: { title: string; questions: Question[] };
  status: GameStatus;
  startedAt: Date;
  endedAt: Date;
  playerCount: number;
  /** Asked questions only. */
  questionStats: QuestionStats[];
  hardestQIndex: number | null;
};

export type PlayerAnswer = FinishedAnswer & { qIndex: number };

export type PlayerResultDoc = {
  /** Made from both ids, so that saving a game twice cannot store a player twice. */
  _id: string;
  gameId: string;
  playerId: string;
  nickname: string;
  /** The first question this player could answer. */
  fromQ: number;
  finalScore: number;
  rank: number;
  correctCount: number;
  /** Given answers only. */
  answers: PlayerAnswer[];
};

function statsOf(question: Question, qIndex: number, players: FinishedPlayer[]): QuestionStats {
  const answers = players.map((player) => player.answers[qIndex]).filter((answer) => !!answer);
  const distribution = Object.fromEntries(question.options.map(({ id }) => [id, 0]));
  for (const id of answers.flatMap((answer) => answer.optionIds)) {
    distribution[id] = (distribution[id] ?? 0) + 1;
  }
  const times = answers.map((answer) => answer.responseMs).filter((ms) => ms !== null);
  const average = shareOf(
    times.reduce((sum, ms) => sum + ms, 0),
    times.length,
  );
  return {
    qIndex,
    eligible: players.filter((player) => player.fromQ <= qIndex).length,
    answered: answers.length,
    correct: answers.filter((answer) => answer.correct).length,
    avgResponseMs: average === null ? null : Math.round(average),
    distribution,
  };
}

/** The lowest share of right answers, then the longest average time, then the earliest. */
function hardest(stats: QuestionStats[]): number | null {
  const share = (q: QuestionStats) => shareOf(q.correct, q.eligible) ?? 1;
  const [first] = stats
    .filter((q) => q.eligible > 0)
    .sort(
      (a, b) =>
        share(a) - share(b) ||
        (b.avgResponseMs ?? 0) - (a.avgResponseMs ?? 0) ||
        a.qIndex - b.qIndex,
    );
  return first?.qIndex ?? null;
}

/** An ObjectId starts with the second in which it was made. */
const createdAt = (objectId: string) => parseInt(objectId.slice(0, 8), 16) * 1000;

/** What is stored about a finished game. The same game always gives the same documents. */
export function buildResults(game: FinishedGame): {
  session: GameSession;
  players: PlayerResultDoc[];
} {
  const { state, quiz, players } = game;
  const { gameId, hostId, quizId, code, qIndex, total } = state;
  // Games that were partly run by the version before Phase 4 lack one time or both.
  const startedAt = state.startedAt || createdAt(gameId);
  const endedAt = state.endedAt || state.revealAt || startedAt;
  const questionStats = quiz.questions
    .slice(0, qIndex + 1)
    .map((question, i) => statsOf(question, i, players));
  return {
    session: {
      _id: gameId,
      code,
      quizId,
      hostId,
      quizSnapshot: { title: quiz.title, questions: quiz.questions },
      status: qIndex + 1 === total ? 'ended' : 'aborted',
      startedAt: new Date(startedAt),
      endedAt: new Date(endedAt),
      playerCount: players.length,
      questionStats,
      hardestQIndex: hardest(questionStats),
    },
    players: players.map(({ id, nickname, fromQ, score, answers }, index) => {
      const given = answers.flatMap((answer, i) => (answer ? [{ qIndex: i, ...answer }] : []));
      return {
        _id: `${gameId}:${id}`,
        gameId,
        playerId: id,
        nickname,
        fromQ,
        finalScore: score,
        rank: index + 1,
        correctCount: given.filter((answer) => answer.correct).length,
        answers: given,
      };
    }),
  };
}
