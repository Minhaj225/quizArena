import { formatPercent, formatSeconds } from '@quizarena/shared';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { FinishedGame } from '../src/game/gameStore.js';
import { buildResults } from '../src/game/results.js';
import type { Mail } from '../src/infra/mailer.js';
import { GameSessionModel } from '../src/models/gameSession.js';
import { PlayerResultModel } from '../src/models/playerResult.js';
import { UserModel } from '../src/models/user.js';
import { readResults } from '../src/results/readResults.js';
import { createSendReport } from '../src/results/report.js';
import { finishedGame } from './helpers/finishedGame.js';
import { useTestDb } from './helpers/testDb.js';

useTestDb('report');
const logger = pino({ level: 'silent' });
const send = vi.fn<(mail: Mail) => Promise<void>>().mockResolvedValue(undefined);
const sendReport = createSendReport({
  mailer: { enabled: true, send },
  appUrl: 'https://app.test',
  logger,
});

let users = 0;
async function saved(game: FinishedGame = finishedGame()) {
  const user = await UserModel.create({
    email: `host${(users += 1)}@example.com`,
    passwordHash: 'x',
    name: 'Ana',
  });
  game.state.hostId = user.id;
  const { session, players } = buildResults(game);
  await PlayerResultModel.insertMany(players);
  await GameSessionModel.create(session);
  return { gameId: session._id, hostId: session.hostId, email: user.email };
}
async function reportOf(gameId: string): Promise<Mail> {
  send.mockClear();
  await sendReport({ gameId, key: `report-${gameId}` });
  const [mail] = send.mock.calls[0] ?? [];
  if (!mail) throw new Error('nothing was sent');
  return mail;
}

describe('the report', () => {
  it('goes to the host, with the CSV and a link to the results', async () => {
    const { gameId, email } = await saved();
    const mail = await reportOf(gameId);
    expect(mail).toMatchObject({
      to: email,
      subject: 'Results: Capitals',
      idempotencyKey: `report-${gameId}`,
      attachments: [{ filename: 'quizarena-123456-2026-12-27.csv' }],
    });
    expect(mail.attachments[0]?.content.toString()).toContain('Ana,2020,2');
    for (const body of [mail.html, mail.text]) {
      expect(body).toContain(`https://app.test/games/${gameId}`);
      expect(body).toContain('27 Dec 2026, 14:05 UTC');
    }
  });

  it('has the same numbers as the results page', async () => {
    const { gameId, hostId } = await saved();
    const results = await readResults(gameId, hostId);
    const { html, text } = await reportOf(gameId);
    if (!results) throw new Error();
    const numbers = [
      formatPercent(results.accuracy),
      formatSeconds(results.avgResponseMs),
      ...results.questions.flatMap((q) => [
        formatPercent(q.accuracy),
        formatSeconds(q.avgResponseMs),
      ]),
      ...results.players.map((p) => p.score.toLocaleString('en')),
    ];
    for (const number of numbers) {
      expect(html).toContain(number);
      expect(text).toContain(number);
    }
    // The hardest question.
    expect(text).toContain('Hardest question: Capital of France? (33%)');
  });

  it('shows names, titles and questions as text, not as HTML', async () => {
    const game = finishedGame();
    game.quiz.title = 'A <script>alert(1)</script>\r\nBcc: x@y.z';
    (game.players[0] as { nickname: string }).nickname = '<b>Ana</b> & "co"';
    const [question] = game.quiz.questions;
    if (question) game.quiz.questions[0] = { ...question, text: '2 < 3 <img src=x>?' };
    const { html, subject, text } = await reportOf((await saved(game)).gameId);
    expect(html).not.toMatch(/<script|<b>Ana|<img/);
    expect(html).toContain('&lt;b&gt;Ana&lt;/b&gt; &amp; &quot;co&quot;');
    expect(html).toContain('2 &lt; 3 &lt;img src=x&gt;?');
    expect(text).toContain('<b>Ana</b> & "co"');
    expect(subject).not.toMatch(/[\r\n]/);
  });

  it('lists ten players and says how many there were', async () => {
    const game = finishedGame();
    game.players = Array.from({ length: 12 }, (_, i) => ({
      ...{ id: `p${i}`, nickname: `Player-${i + 1}!`, fromQ: 0, score: 100 - i },
      answers: [null, null, null],
    }));
    const { text } = await reportOf((await saved(game)).gameId);
    expect(text).toContain('Player-10!');
    expect(text).not.toContain('Player-11!');
    expect(text).toContain('12 players');
  });

  it('copes with a game without players or answers', async () => {
    const { html, text } = await reportOf((await saved({ ...finishedGame(), players: [] })).gameId);
    expect(html + text).not.toMatch(/NaN|null|undefined/);
  });

  it('is the same to the last byte when it is built again, as Resend demands', async () => {
    const { gameId } = await saved();
    expect(await reportOf(gameId)).toEqual(await reportOf(gameId));
  });

  it('is not sent when the account is gone', async () => {
    const { gameId, hostId } = await saved();
    await UserModel.deleteOne({ _id: hostId });
    send.mockClear();
    await sendReport({ gameId, key: 'k' });
    expect(send).not.toHaveBeenCalled();
  });
});
