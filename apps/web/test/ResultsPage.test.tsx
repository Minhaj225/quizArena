import type { GameResultsDto } from '@quizarena/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  count,
  loggedIn,
  renderApp,
  unauthorized,
  type Handlers,
  type Reply,
} from './helpers/render';

const ID = 'a'.repeat(24);
const PATH = `/api/games/${ID}`;
const options = ['Paris', 'Rome', 'Oslo'].map((text, i) => ({ id: `o${i}`, text }));
const question = (text: string) => ({
  ...{ id: text, type: 'single' as const, text, options, correctOptionIds: ['o0'] },
  ...{ timeLimitSec: 20, points: 1000 as const },
});

const results: GameResultsDto = {
  ...{ id: ID, title: 'Capitals', code: '123456', status: 'ended' },
  startedAt: '2026-12-27T14:00:00.000Z',
  endedAt: '2026-12-27T14:05:00.000Z',
  ...{ playerCount: 3, questionCount: 2, totalQuestions: 2, emailEnabled: true },
  ...{ accuracy: 0.5, avgResponseMs: 4321, hardestQIndex: 1 },
  questions: [
    {
      ...{ qIndex: 0, eligible: 3, answered: 3, correct: 2, accuracy: 2 / 3, avgResponseMs: 3000 },
      distribution: { o0: 2, o1: 1 },
      question: question('Capital of France?'),
    },
    {
      ...{ qIndex: 1, eligible: 3, answered: 2, correct: 1, accuracy: 1 / 3, avgResponseMs: 6300 },
      distribution: { o0: 1, o2: 1 },
      question: question('City of love?'),
    },
  ],
  players: [
    { id: 'p1', rank: 1, nickname: 'Ana', score: 12_345, correctCount: 2 },
    { id: 'p2', rank: 2, nickname: 'Bob', score: 900, correctCount: 1 },
    { id: 'p3', rank: 3, nickname: '<b>Cem', score: 0, correctCount: 0 },
  ],
};
const saved = (change: Partial<GameResultsDto> = {}): Reply => ({
  body: { state: 'saved', results: { ...results, ...change } },
});
const open = (reply: Reply, more: Handlers = {}) =>
  renderApp(`/games/${ID}`, { ...loggedIn, [`GET ${PATH}`]: () => reply, ...more });
const button = (name: string) => screen.findByRole('button', { name });

describe('results', () => {
  it('shows the summary, every question and every player', async () => {
    open(saved());
    expect(await screen.findByRole('heading', { level: 1, name: 'Capitals' })).toBeTruthy();
    const page = screen.getByRole('main').textContent;
    expect(page).toContain('3 players');
    expect(page).toContain('2026');
    expect(page).toContain('50%');
    expect(page).toContain('4.3 s');
    expect(page).not.toContain('Ended early');
    expect(screen.getByText('Hardest question').nextSibling?.textContent).toContain(
      'City of love?',
    );

    const [first, second] = within(screen.getByRole('list', { name: 'Questions' }))
      .getAllByRole('listitem')
      .filter((item) => item.querySelector('details'));
    expect(first?.textContent).toContain('Capital of France?');
    expect(first?.textContent).toContain('67%');
    expect(second?.textContent).toContain('33%');
    expect(second?.querySelector('svg rect[width^="33.3"]')).toBeTruthy();

    const rows = within(screen.getByRole('table', { name: 'Players' })).getAllByRole('row');
    const cells = rows.map((row) => [...row.children].map((cell) => cell.textContent));
    expect(cells).toEqual([
      ['Rank', 'Nickname', 'Score', 'Right answers'],
      ['1', 'Ana', '12,345', '2'],
      ['2', 'Bob', '900', '1'],
      ['3', '<b>Cem', '0', '0'],
    ]);
  });

  it('shows who chose what on request', async () => {
    const { user } = open(saved());
    const [first] = await screen.findAllByText('Show answers');
    const details = first?.closest('details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    await user.click(first as HTMLElement);
    expect(details.open).toBe(true);
    const items = within(details).getAllByRole('listitem', { hidden: true });
    expect(items.map((item) => item.textContent)).toEqual(['Paris2', 'Rome1', 'Oslo0']);
    expect(within(items[0] as HTMLElement).getByLabelText('Right answer')).toBeTruthy();
    expect(within(items[1] as HTMLElement).queryByLabelText('Right answer')).toBeNull();
    expect(details.textContent).toContain('2 of 3 right, 3 answered, 3.0 s on average');
  });

  it('says that a game ended early', async () => {
    open(saved({ status: 'aborted', totalQuestions: 5 }));
    expect(await screen.findByText('Ended early, after 2 of 5 questions')).toBeTruthy();
  });

  it('has a dash instead of numbers that do not exist', async () => {
    const empty = { answered: 0, correct: 0, eligible: 0, accuracy: null, avgResponseMs: null };
    open(
      saved({
        ...{ accuracy: null, avgResponseMs: null, hardestQIndex: null, players: [] },
        playerCount: 0,
        questions: results.questions.map((q) => ({ ...q, ...empty, distribution: {} })),
      }),
    );
    await screen.findByRole('heading', { name: 'Capitals' });
    const page = screen.getByRole('main').textContent;
    expect(page).not.toMatch(/NaN|null|undefined/);
    expect(page).toContain('–');
    expect(page).not.toContain('Hardest question');
  });

  it('says when there is no such game', async () => {
    renderApp(`/games/${ID}`, loggedIn);
    expect(await screen.findByText('Game not found')).toBeTruthy();
  });

  it('can be tried again when loading fails', async () => {
    const handlers: Handlers = { [`GET ${PATH}`]: () => ({ status: 500, body: {} }) };
    const { user } = renderApp(`/games/${ID}`, Object.assign(handlers, loggedIn));
    expect((await screen.findByRole('alert')).textContent).toContain('Something went wrong');
    handlers[`GET ${PATH}`] = () => saved();
    await user.click(await button('Try again'));
    expect(await screen.findByRole('heading', { name: 'Capitals' })).toBeTruthy();
  });
});

describe('before the results are saved', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('links to the control page while the game is running', async () => {
    open({ body: { state: 'live' } });
    expect(await screen.findByText('This game is still running')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Go to the game' });
    expect(link.getAttribute('href')).toBe(`/host/${ID}`);
  });

  it('shows the results as soon as they are there', async () => {
    let reply: Reply = { body: { state: 'saving' } };
    const { calls } = open({}, { [`GET ${PATH}`]: () => reply });
    expect(await screen.findByText('Saving results…')).toBeTruthy();
    // A restart of the server in between does not matter.
    reply = { status: 502, body: {} };
    await wait(2100);
    expect(screen.getByText('Saving results…')).toBeTruthy();
    reply = saved();
    await wait(2100);
    expect(await screen.findByRole('heading', { name: 'Capitals' })).toBeTruthy();
    const asked = count(calls, `GET ${PATH}`);
    await wait(10_000);
    expect(count(calls, `GET ${PATH}`)).toBe(asked);
  });

  it('says so when it takes long', async () => {
    open({ body: { state: 'saving' } });
    await screen.findByText('Saving results…');
    const slow = /This takes longer than usual. The results are safe and will appear here./;
    await wait(13_000);
    expect(screen.queryByText(slow)).toBeNull();
    await wait(3000);
    expect(screen.getByText(slow)).toBeTruthy();
  });
});

describe('Download CSV', () => {
  const CSV = `GET ${PATH}/results.csv`;
  let files: { name: string; blob: Blob }[];
  beforeEach(() => {
    files = [];
    let blob: Blob;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      files.push({ name: this.download, blob });
    });
    URL.createObjectURL = (object) => {
      blob = object as Blob;
      return 'blob:csv';
    };
    URL.revokeObjectURL = () => {};
  });
  afterEach(() => vi.restoreAllMocks());

  it('saves one file, also after the login had to be renewed', async () => {
    let renewed = false;
    const { user, calls, store } = open(saved(), {
      'POST /api/auth/refresh': () => {
        renewed = true;
        return { status: 204 };
      },
      [CSV]: () => (renewed ? { text: '\uFEFFRank,Nickname\r\n1,अमित\r\n' } : unauthorized),
    });
    await user.click(await button('Download CSV'));
    await waitFor(() => expect(files).toHaveLength(1));
    expect(files[0]?.name).toBe('quizarena-123456-2026-12-27.csv');
    const bytes = new Uint8Array(await (files[0]?.blob as Blob).arrayBuffer());
    // The mark that makes Excel read UTF-8 must survive.
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes)).toContain('अमित');
    expect(count(calls, CSV)).toBe(2);
    expect(JSON.stringify(store.getState())).not.toContain('अमित');
  });

  it('says so when it fails, and saves nothing', async () => {
    const { user } = open(saved(), { [CSV]: () => ({ status: 500, body: {} }) });
    await user.click(await button('Download CSV'));
    expect((await screen.findByRole('alert')).textContent).toBe('Something went wrong. Try again.');
    expect(files).toEqual([]);
  });
});

describe('Email me the report', () => {
  const EMAIL = `POST ${PATH}/email-report`;
  const name = 'Email me the report';

  it('asks once on a double click, and confirms', async () => {
    const { calls } = open(saved(), { [EMAIL]: () => ({ status: 202, body: {} }) });
    const send = await button(name);
    // In one act(), so React cannot disable the button between the clicks.
    act(() => {
      send.click();
      send.click();
    });
    expect(await screen.findByText('Report is on its way')).toBeTruthy();
    expect(count(calls, EMAIL)).toBe(1);
  });

  it('does not hold up the download', async () => {
    const { user, calls } = open(saved(), {
      [EMAIL]: () => new Promise<Reply>(() => {}),
      [`GET ${PATH}/results.csv`]: () => ({ status: 500, body: {} }),
    });
    await user.click(await button(name));
    await user.click(await button('Download CSV'));
    await screen.findByRole('alert');
    expect(count(calls, `GET ${PATH}/results.csv`)).toBe(1);
  });

  it.each([
    [429, 'Too many attempts. Wait a moment.'],
    [409, 'Email reports are not set up on this server'],
  ])('shows the reason of a refusal with %i', async (status, message) => {
    const { user } = open(saved(), { [EMAIL]: () => ({ status, body: { message } }) });
    await user.click(await button(name));
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    expect(screen.getByRole('button', { name })).toBeTruthy();
  });

  it('is not offered when the server sends no emails', async () => {
    open(saved({ emailEnabled: false }));
    expect(await screen.findByText('Email reports are not set up on this server')).toBeTruthy();
    expect(screen.queryByRole('button', { name })).toBeNull();
  });
});
