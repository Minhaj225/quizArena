import { describe, expect, it } from 'vitest';
import { buildResults } from '../src/game/results.js';
import { finishedGame, right, wrong } from './helpers/finishedGame.js';

describe('buildResults', () => {
  it('works out the statistics of every question', () => {
    const { session } = buildResults(finishedGame());
    expect(session.questionStats).toEqual([
      // Cem joined later, so three could answer. Dan did not.
      {
        ...{ qIndex: 0, eligible: 3, answered: 2, correct: 1, avgResponseMs: 2000 },
        distribution: { a: 1, b: 1, c: 0 },
      },
      {
        ...{ qIndex: 1, eligible: 4, answered: 3, correct: 2, avgResponseMs: 3667 },
        distribution: { a: 3, b: 0, c: 2 },
      },
      {
        ...{ qIndex: 2, eligible: 4, answered: 4, correct: 2, avgResponseMs: 6500 },
        distribution: { a: 1, b: 2, c: 1 },
      },
    ]);
    expect(session.hardestQIndex).toBe(0);
  });

  it('describes the game', () => {
    const game = finishedGame();
    const { session } = buildResults(game);
    const { gameId, hostId, quizId } = game.state;
    expect(session).toMatchObject({
      ...{ _id: gameId, hostId, quizId, code: '123456', status: 'ended', playerCount: 4 },
      startedAt: new Date('2026-12-27T14:00:00Z'),
      endedAt: new Date('2026-12-27T14:05:00Z'),
      quizSnapshot: { title: 'Capitals', questions: game.quiz.questions },
    });
  });

  it('gives every player a rank, a score and the answers that make it up', () => {
    const game = finishedGame();
    const { players } = buildResults(game);
    expect(players.map((p) => [p.rank, p.nickname, p.finalScore, p.correctCount])).toEqual([
      [1, 'Ana', 2020, 2],
      [2, 'Cem', 900, 1],
      [3, 'Dan', 800, 1],
      [4, 'Bob', 750, 1],
    ]);
    for (const player of players) {
      expect(player.answers.reduce((sum, a) => sum + a.points, 0)).toBe(player.finalScore);
    }
    expect(players[1]).toMatchObject({
      _id: `${game.state.gameId}:9995-cem`,
      ...{ gameId: game.state.gameId, playerId: '9995-cem', fromQ: 1 },
      answers: [
        { qIndex: 1, optionIds: ['a', 'c'], correct: true, points: 900, responseMs: 4000 },
        { qIndex: 2, optionIds: ['c'], correct: false, points: 0, responseMs: 2000 },
      ],
    });
  });

  it('takes the slower of two equally hard questions, then the earlier', () => {
    const game = finishedGame();
    const [ana] = game.players;
    if (!ana) throw new Error();
    game.players = [{ ...ana, answers: [wrong(1000), wrong(3000), wrong(3000)] }];
    expect(buildResults(game).session.hardestQIndex).toBe(1);
  });

  it('copes with a question that nobody answered', () => {
    const game = finishedGame();
    game.players = game.players.map((p) => ({ ...p, answers: [null, null, null] }));
    const { session } = buildResults(game);
    expect(session.questionStats[1]).toEqual({
      ...{ qIndex: 1, eligible: 4, answered: 0, correct: 0, avgResponseMs: null },
      distribution: { a: 0, b: 0, c: 0 },
    });
    expect(session.hardestQIndex).toBe(0);
    expect(JSON.stringify(session)).not.toContain('NaN');
  });

  it('copes with a game from which everyone was removed', () => {
    const { session, players } = buildResults({ ...finishedGame(), players: [] });
    expect(players).toEqual([]);
    expect(session).toMatchObject({ playerCount: 0, hardestQIndex: null });
    expect(session.questionStats[0]).toMatchObject({ eligible: 0, avgResponseMs: null });
  });

  it('marks a game that ended early, and counts only what was asked', () => {
    const game = finishedGame({ qIndex: 0 });
    game.players = game.players.map((p) => ({ ...p, answers: p.answers.slice(0, 1) }));
    const { session } = buildResults(game);
    expect(session.status).toBe('aborted');
    expect(session.questionStats).toHaveLength(1);
    expect(session.quizSnapshot.questions).toHaveLength(3);
  });

  it('leaves answers without a time out of the average', () => {
    const game = finishedGame();
    const [ana, , , bob] = game.players;
    if (!ana || !bob) throw new Error();
    ana.answers[0] = { ...right(0, 975), responseMs: null };
    expect(buildResults(game).session.questionStats[0]).toMatchObject({
      answered: 2,
      avgResponseMs: 3000,
    });
  });

  it('falls back to the creation time for a game that an older version started', () => {
    const game = finishedGame({ gameId: '6950a1c0'.padEnd(24, '0'), startedAt: 0 });
    expect(buildResults(game).session.startedAt).toEqual(new Date(0x6950a1c0 * 1000));
  });

  it('has a sensible end for games that were ended by the version before', () => {
    const revealAt = Date.UTC(2026, 11, 27, 14, 4);
    const startedAt = Date.UTC(2026, 11, 27, 14, 0);
    const endOf = (over: object) =>
      buildResults(finishedGame({ endedAt: 0, startedAt, ...over })).session.endedAt.getTime();
    expect(endOf({ revealAt })).toBe(revealAt);
    expect(endOf({ revealAt: 0 })).toBe(startedAt);
  });
});
