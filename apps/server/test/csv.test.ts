import { describe, expect, it } from 'vitest';
import { buildResults } from '../src/game/results.js';
import { PlayerResultModel } from '../src/models/playerResult.js';
import { csvLines } from '../src/results/csv.js';
import { finishedGame, right } from './helpers/finishedGame.js';
import { parseCsv } from './helpers/parseCsv.js';
import { useTestDb } from './helpers/testDb.js';

useTestDb('csv');

async function csvOf(game = finishedGame()) {
  const { session, players } = buildResults(game);
  await PlayerResultModel.insertMany(players);
  const asked = session.quizSnapshot.questions.slice(0, session.questionStats.length);
  let csv = '';
  for await (const line of csvLines(session._id, asked)) csv += line;
  return csv;
}

describe('csvLines', () => {
  it('has a row per player and four columns per question', async () => {
    const csv = await csvOf();
    expect(csv.startsWith('\uFEFFRank,')).toBe(true);
    expect(csv.endsWith('\r\n')).toBe(true);
    const [header, ana, cem, dan] = parseCsv(csv.slice(1));
    expect(header).toEqual([
      ...['Rank', 'Nickname', 'Score', 'Correct answers', 'Answered', 'Average response (s)'],
      ...['Q1 answer', 'Q1 result', 'Q1 points', 'Q1 time (s)'],
      ...['Q2 answer', 'Q2 result', 'Q2 points', 'Q2 time (s)'],
      ...['Q3 answer', 'Q3 result', 'Q3 points', 'Q3 time (s)'],
    ]);
    expect(ana).toEqual([
      ...['1', 'Ana', '2020', '2', '3', '3.000'],
      ...['Option b', 'right', '975', '1.000'],
      ...['Option a; Option c', 'right', '1045', '2.000'],
      ...['Option a', 'wrong', '0', '6.000'],
    ]);
    expect(cem?.slice(6, 10)).toEqual(['', 'not joined yet', '0', '']);
    expect(dan?.slice(6, 10)).toEqual(['', 'no answer', '0', '']);
  });

  it('keeps names whole, and makes no formula out of them', async () => {
    const names = ['=HYPERLINK("http://x")', '+1+1', '@SUM(A1)', '-2+3', 'a,"b"', 'अमित', '<b>x'];
    const game = finishedGame();
    game.players = names.map((nickname, i) => ({
      ...{ id: `p${i}`, nickname, fromQ: 0, score: 0 },
      answers: [null, null, null],
    }));
    const rows = parseCsv((await csvOf(game)).slice(1)).slice(1);
    expect(rows.map((row) => row[1])).toEqual([
      `'=HYPERLINK("http://x")`,
      ...["'+1+1", "'@SUM(A1)", "'-2+3", 'a,"b"', 'अमित', '<b>x'],
    ]);
    expect(rows.every((row) => row.length === 18)).toBe(true);
  });

  it('leaves answers that are plain numbers as they are', async () => {
    const game = finishedGame({ qIndex: 0 });
    const [question] = game.quiz.questions;
    if (!question) throw new Error();
    const options = [
      { id: 'a', text: '-5' },
      { id: 'b', text: '-5+x' },
    ];
    game.quiz.questions = [{ ...question, options }];
    game.players = ['a', 'b'].map((id, i) => ({
      ...{ id: `p${i}`, nickname: `P${i}`, fromQ: 0, score: 0, answers: [right(1, 0, [id])] },
    }));
    const [, first, second] = parseCsv((await csvOf(game)).slice(1));
    expect(first?.[6]).toBe('-5');
    expect(second?.[6]).toBe("'-5+x");
  });

  it('has only the header when there are no players', async () => {
    const csv = await csvOf({ ...finishedGame(), players: [] });
    expect(parseCsv(csv)).toHaveLength(1);
  });
});
