import type { Question } from '@quizarena/shared';
import { PlayerResultModel, type StoredPlayer } from '../models/playerResult.js';

/** Tells Excel that the file is UTF-8. Without it, Hindi names turn into gibberish. */
const BOM = '\uFEFF';
const NUMBER = /^[+-]?\d+([.,]\d+)?$/;

/** Text from players and hosts. A spreadsheet would run it as a formula if it looks like one. */
const text = (value: string) =>
  /^[=+\-@\t\r]/.test(value) && !NUMBER.test(value) ? `'${value}` : value;

const seconds = (ms: number | null) => (ms === null ? '' : (ms / 1000).toFixed(3));

function line(cells: (string | number)[]): string {
  const quoted = cells.map((cell) => {
    const value = String(cell);
    return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  });
  return `${quoted.join(',')}\r\n`;
}

function row(player: StoredPlayer, questions: Question[]): string {
  const { rank, nickname, finalScore, correctCount, fromQ } = player;
  const answers = new Map(player.answers.map((answer) => [answer.qIndex, answer]));
  const times = player.answers.flatMap(({ responseMs }) =>
    typeof responseMs === 'number' ? [responseMs] : [],
  );
  const average = times.length ? times.reduce((sum, ms) => sum + ms, 0) / times.length : null;
  return line([
    ...[rank, text(nickname), finalScore, correctCount, player.answers.length, seconds(average)],
    ...questions.flatMap(({ options }, qIndex) => {
      const answer = answers.get(qIndex);
      if (!answer) return ['', qIndex < fromQ ? 'not joined yet' : 'no answer', 0, ''];
      const chosen = options.filter(({ id }) => answer.optionIds.includes(id));
      return [
        text(chosen.map((option) => option.text).join('; ')),
        answer.correct ? 'right' : 'wrong',
        answer.points,
        seconds(answer.responseMs ?? null),
      ];
    }),
  ]);
}

/** The results as CSV, best rank first, read from the database as they are needed. */
export async function* csvLines(gameId: string, questions: Question[]): AsyncGenerator<string> {
  const perQuestion = questions.flatMap((_, i) =>
    ['answer', 'result', 'points', 'time (s)'].map((column) => `Q${i + 1} ${column}`),
  );
  const columns = ['Rank', 'Nickname', 'Score', 'Correct answers', 'Answered'];
  yield BOM + line([...columns, 'Average response (s)', ...perQuestion]);
  const players = PlayerResultModel.find({ gameId }).sort({ rank: 1 }).lean().cursor();
  for await (const player of players) yield row(player, questions);
}
