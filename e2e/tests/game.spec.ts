import { readFile } from 'node:fs/promises';
import { devices, expect, test, type Browser, type Page } from '@playwright/test';
import { addQuestion, checkA11y, scoreOf } from './helpers.js';

const TITLE = 'Friday trivia';
const crashes: string[] = [];

/** An unhandled error in any of the pages fails the test at the end. */
function watch(page: Page, name: string): Page {
  page.on('pageerror', (err) => crashes.push(`${name}: ${err.message}`));
  return page;
}

async function openPhone(browser: Browser, name: string): Promise<Page> {
  const context = await browser.newContext({ ...devices['Pixel 7'] });
  return watch(await context.newPage(), name);
}

async function join(phone: Page, nickname: string): Promise<void> {
  await phone.getByLabel('Nickname').fill(nickname);
  await phone.getByRole('button', { name: 'Join game' }).click();
  await expect(phone.getByRole('heading', { name: "You're in" })).toBeVisible();
}

const answer = (phone: Page, option: string) =>
  phone.getByRole('button', { name: option, exact: true }).click();

test('a host and two phones play a quiz from sign-up to the results', async ({ page, browser }) => {
  const host = watch(page, 'host');

  await test.step('the host signs up and writes a quiz', async () => {
    await host.goto('/');
    await checkA11y(host, 'start page');
    await host.getByRole('link', { name: 'Host a quiz' }).click();
    await host.getByRole('link', { name: 'Create an account' }).click();
    await host.getByLabel('Name').fill('Asha');
    await host.getByLabel('Email').fill(`asha-${Date.now()}@example.com`);
    await host.getByLabel('Password').fill('correct horse battery');
    await checkA11y(host, 'registration');
    await host.getByRole('button', { name: 'Create account' }).click();

    await host.getByRole('link', { name: 'Create your first quiz' }).click();
    await host.getByLabel('Title').fill(TITLE);
    await checkA11y(host, 'new quiz');
    await host.getByRole('button', { name: 'Create quiz' }).click();
    await addQuestion(host, {
      type: 'Single answer',
      text: 'Which planet is the largest?',
      options: ['Mars', 'Jupiter', 'Venus', 'Saturn'],
      right: ['Jupiter'],
    });
    await addQuestion(host, {
      type: 'Multiple answers',
      text: 'Which of these are prime numbers?',
      options: ['2', '9', '7', '15'],
      right: ['2', '7'],
    });
    await addQuestion(host, {
      type: 'True or false',
      text: 'Lightning is hotter than the surface of the Sun',
      options: [],
      right: ['True'],
    });
    await checkA11y(host, 'editor');
    await host.getByRole('button', { name: 'Publish' }).click();
    await expect(host.getByRole('button', { name: 'Host', exact: true })).toBeVisible();
    await host.getByRole('link', { name: 'QuizArena' }).click();
    await expect(host.getByRole('link', { name: TITLE })).toBeVisible();
    await checkA11y(host, 'dashboard');
  });

  const { projector, ana, ben } = await test.step('two phones join', async () => {
    await host.getByRole('button', { name: `Host ${TITLE}` }).click();
    const popup = host.waitForEvent('popup');
    await host.getByRole('link', { name: 'Open projector' }).click();
    const projector = watch(await popup, 'projector');
    await expect(projector.getByRole('heading', { name: TITLE })).toBeVisible();

    // One types the code, the other scans the QR code.
    const qrCode = projector.getByRole('img', { name: /^QR code for/ });
    const link = (await qrCode.textContent())?.replace('QR code for ', '') ?? '';
    const code = /\/play\/(\d{6})$/.exec(link)?.[1] ?? '';
    expect(code).toHaveLength(6);
    await expect(projector.getByText(`${code.slice(0, 3)} ${code.slice(3)}`)).toBeVisible();

    const ana = await openPhone(browser, 'Ana');
    await ana.goto('/');
    await ana.getByLabel('Game code').fill(code);
    await ana.getByRole('button', { name: 'Join' }).click();
    await expect(ana.getByLabel('Nickname')).toBeVisible();
    await checkA11y(ana, 'phone: nickname');
    await join(ana, 'Ana');
    const ben = await openPhone(browser, 'Ben');
    await ben.goto(link);
    await join(ben, 'Ben');

    const names = projector.getByRole('list', { name: 'Players' }).getByRole('listitem');
    await expect(names).toHaveText(['Ben', 'Ana']);
    await expect(host.getByRole('heading', { name: '2 players' })).toBeVisible();
    await Promise.all([
      checkA11y(host, 'host: lobby'),
      checkA11y(projector, 'projector: lobby'),
      checkA11y(ana, 'phone: lobby'),
    ]);
    return { projector, ana, ben };
  });
  const distribution = projector.getByRole('list', { name: 'Answers' }).getByRole('listitem');
  const next = host.getByRole('button', { name: 'Next question' });

  await test.step('question 1: Ana is right, Ben is wrong', async () => {
    await host.getByRole('button', { name: 'Start game' }).click();
    await expect(ana.getByRole('button', { name: 'Jupiter' })).toBeEnabled();
    await expect(projector.getByRole('list', { name: 'Options' })).toBeVisible();
    await Promise.all([
      checkA11y(host, 'host: question'),
      checkA11y(projector, 'projector: question'),
      checkA11y(ana, 'phone: question'),
    ]);
    await answer(ana, 'Jupiter');
    await expect(ana.getByText('Answer locked in')).toBeVisible();
    await expect(projector.getByText('1 of 2 answered')).toBeVisible();
    await answer(ben, 'Mars');

    // Everyone has answered, so the reveal comes at once.
    await expect(distribution).toHaveText(['Mars1', 'Jupiter1', 'Venus0', 'Saturn0']);
    await expect(
      distribution.filter({ has: projector.getByRole('img', { name: 'Right answer' }) }),
    ).toHaveText('Jupiter1');
    await checkA11y(projector, 'projector: answers');
    await expect(ana.getByRole('heading', { name: 'Correct' })).toBeVisible();
    await expect(ben.getByRole('heading', { name: 'Wrong' })).toBeVisible();
    await expect(ben.getByText('Right answer: Jupiter', { exact: true })).toBeVisible();
    await Promise.all([
      checkA11y(host, 'host: reveal'),
      checkA11y(ana, 'phone: right answer'),
      checkA11y(ben, 'phone: wrong answer'),
    ]);
    expect(await scoreOf(ana)).toBeGreaterThanOrEqual(500);
    expect(await scoreOf(ben)).toBe(0);
    await expect(projector.getByRole('heading', { name: 'Top 2' })).toBeVisible();
    await checkA11y(projector, 'projector: leaderboard');
  });

  await test.step('question 2: a phone is reloaded and keeps its place', async () => {
    await next.click();
    await expect(ana.getByRole('button', { name: '2', exact: true })).toBeEnabled();
    const before = await scoreOf(ana);
    await ana.reload();
    await expect(ana.getByRole('button', { name: '2', exact: true })).toBeEnabled();
    expect(await scoreOf(ana)).toBe(before);
    for (const phone of [ana, ben]) {
      await answer(phone, '2');
      await answer(phone, '7');
      await phone.getByRole('button', { name: 'Send answer' }).click();
    }
    await expect(distribution).toHaveText(['22', '90', '72', '150']);
    await expect(ana.getByText('2 in a row')).toBeVisible();
    await expect(ben.getByRole('heading', { name: 'Correct' })).toBeVisible();
  });

  await test.step('question 3: the host does not wait for Ben', async () => {
    await next.click();
    await answer(ana, 'True');
    await expect(host.getByText('1 of 2 answered')).toBeVisible();
    await host.getByRole('button', { name: 'Close now' }).click();
    await expect(ben.getByRole('heading', { name: 'No answer' })).toBeVisible();
  });

  const scores = await test.step('everyone sees the same podium', async () => {
    await expect(ana.getByText('3 in a row')).toBeVisible();
    const scores = { ana: await scoreOf(ana), ben: await scoreOf(ben) };
    expect(scores.ana).toBeGreaterThan(scores.ben);
    expect(scores.ben).toBeGreaterThan(0);
    await host.getByRole('button', { name: 'Show podium' }).click();
    const podium = [
      `Ana1${scores.ana.toLocaleString('en-US')}`,
      `Ben2${scores.ben.toLocaleString('en-US')}`,
    ];
    for (const screen of [host, projector, ana, ben]) {
      const places = screen.getByRole('list', { name: 'Podium' }).getByRole('listitem');
      await expect(places).toHaveText(podium);
    }
    await expect(ana.getByText('Rank 1 of 2').last()).toBeVisible();
    await Promise.all([
      checkA11y(host, 'host: podium'),
      checkA11y(projector, 'projector: podium'),
      checkA11y(ana, 'phone: podium'),
    ]);
    return scores;
  });

  await test.step('the results and the CSV agree with the phones', async () => {
    await host.getByRole('link', { name: 'See results' }).click();
    const rows = host.getByRole('table', { name: 'Players' }).getByRole('row');
    await expect(rows).toHaveText([
      'RankNicknameScoreRight answers',
      `1Ana${scores.ana.toLocaleString('en-US')}3`,
      `2Ben${scores.ben.toLocaleString('en-US')}1`,
    ]);
    await expect(host.getByText('Email reports are not set up on this server')).toBeVisible();
    await checkA11y(host, 'results');

    const download = host.waitForEvent('download');
    await host.getByRole('button', { name: 'Download CSV' }).click();
    const csv = await readFile(await (await download).path(), 'utf8');
    const [, first, second] = csv.split('\r\n');
    expect(first).toMatch(new RegExp(`^1,Ana,${scores.ana},3,3,`));
    expect(second).toMatch(new RegExp(`^2,Ben,${scores.ben},1,2,`));
  });

  expect(crashes).toEqual([]);
});
