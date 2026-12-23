import { formatPercent, formatSeconds, resultsFileName } from '@quizarena/shared';
import type { Mail, Mailer } from '../infra/mailer.js';
import type { Logger } from '../logger.js';
import { GameSessionModel } from '../models/gameSession.js';
import { UserModel } from '../models/user.js';
import { csvLines } from './csv.js';
import { readResults, type SavedResults } from './readResults.js';

const TOP = 10;

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escape = (text: string) => text.replace(/[&<>"']/g, (char) => ENTITIES[char] ?? char);

const dateFormat = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});
const formatDate = (iso: string) => `${dateFormat.format(new Date(iso))} UTC`;
const formatScore = (score: number) => score.toLocaleString('en');

const CELL = 'padding:6px 12px 6px 0;border-bottom:1px solid #cdd2e4;text-align:left';
const table = (head: string[], rows: string[][]) =>
  `<table style="border-collapse:collapse;width:100%"><tr>${head
    .map((cell) => `<th style="${CELL}">${escape(cell)}</th>`)
    .join('')}</tr>${rows
    .map((row) => `<tr>${row.map((c) => `<td style="${CELL}">${escape(c)}</td>`).join('')}</tr>`)
    .join('')}</table>`;

/** The email without its attachment. The same results always give the same text. */
export function buildReport(
  results: SavedResults,
  appUrl: string,
): Pick<Mail, 'subject' | 'html' | 'text'> {
  const { id, title, endedAt, playerCount, accuracy, avgResponseMs, hardestQIndex } = results;
  const name = title.replace(/\s+/g, ' ').trim() || 'Untitled quiz';
  const link = `${appUrl}/games/${id}`;
  const hardest = results.questions.find((q) => q.qIndex === hardestQIndex);
  const facts = [
    formatDate(endedAt),
    playerCount === 1 ? '1 player' : `${playerCount} players`,
    `Right answers: ${formatPercent(accuracy)}`,
    `Average response time: ${formatSeconds(avgResponseMs)}`,
    ...(results.status === 'aborted'
      ? [`Ended early, after ${results.questionCount} of ${results.totalQuestions} questions`]
      : []),
    ...(hardest
      ? [`Hardest question: ${hardest.question.text} (${formatPercent(hardest.accuracy)})`]
      : []),
  ];
  const top = results.players
    .slice(0, TOP)
    .map((p) => [String(p.rank), p.nickname, formatScore(p.score)]);
  const questions = results.questions.map((q) => [
    String(q.qIndex + 1),
    q.question.text,
    formatPercent(q.accuracy),
    formatSeconds(q.avgResponseMs),
  ]);

  const text = [
    name,
    '',
    ...facts,
    '',
    `Top ${top.length}`,
    ...top.map(([rank, nickname, score]) => `${rank}. ${nickname}: ${score}`),
    '',
    'Questions: right answers, average time',
    ...questions.map(([n, question, share, time]) => `${n}. ${question}: ${share}, ${time}`),
    '',
    `All results: ${link}`,
    'The attached CSV has every answer of every player.',
    '',
  ].join('\n');

  const html = `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px;background:#f1f3fa;color:#1b1f3b;font-family:system-ui,sans-serif;font-size:16px;line-height:1.5">
<div style="max-width:640px;margin:0 auto;padding:24px;background:#ffffff">
<h1 style="margin:0 0 12px;font-size:24px">${escape(name)}</h1>
<p>${facts.map(escape).join('<br>')}</p>
<p><a href="${escape(link)}" style="display:inline-block;padding:10px 18px;background:#1b1f3b;color:#ffffff;text-decoration:none;font-weight:600">See all results</a></p>
<h2 style="font-size:18px">Top ${top.length}</h2>
${table(['Rank', 'Nickname', 'Score'], top)}
<h2 style="font-size:18px">Questions</h2>
${table(['', 'Question', 'Right answers', 'Average time'], questions)}
<p>The attached CSV has every answer of every player.</p>
</div></body></html>`;

  return { subject: `Results: ${name}`, html, text };
}

/** Sends the results of a saved game to its host. */
export function createSendReport(deps: { mailer: Mailer; appUrl: string; logger: Logger }) {
  const { mailer, appUrl, logger } = deps;

  return async function sendReport({ gameId, key }: { gameId: string; key: string }) {
    const session = await GameSessionModel.findById(gameId, { hostId: 1 }).lean();
    const hostId = session?.hostId.toString() ?? '';
    const results = session && (await readResults(gameId, hostId));
    if (!results) throw new Error('The game is not saved');
    const host = await UserModel.findById(hostId).lean();
    if (!host) {
      logger.warn({ gameId }, 'no report: the account of the host is gone');
      return;
    }
    const lines: string[] = [];
    const asked = results.questions.map((q) => q.question);
    for await (const line of csvLines(gameId, asked)) lines.push(line);
    const filename = resultsFileName(results.code, results.endedAt);
    await mailer.send({
      to: host.email,
      ...buildReport(results, appUrl),
      attachments: [{ filename, content: Buffer.from(lines.join('')) }],
      idempotencyKey: key,
    });
    if (mailer.enabled) logger.info({ gameId }, 'report sent');
  };
}
