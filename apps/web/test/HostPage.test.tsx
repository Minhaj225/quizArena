import type { HostSnapshot, QuizDto, QuizSummaryDto } from '@quizarena/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeSockets, ok, refuse, type Replies } from './helpers/fakeSocket';
import { asking, GAME, hostSnapshot, publicQuestion, reveal } from './helpers/game';
import { count, loggedIn, renderApp, type Handlers } from './helpers/render';

const now = '2026-12-23T10:00:00.000Z';
const quiz: QuizDto = {
  id: 'q1',
  title: 'Geography',
  description: '',
  status: 'published',
  questions: [
    {
      id: 'x1',
      type: 'single',
      text: 'Capital of France?',
      options: [
        { id: 'a', text: 'Paris' },
        { id: 'b', text: 'Rome' },
      ],
      correctOptionIds: ['a'],
      timeLimitSec: 20,
      points: 1000,
    },
  ],
  createdAt: now,
  updatedAt: now,
};
const summary = (over: Partial<QuizSummaryDto> = {}): QuizSummaryDto => {
  const { id, title, status, updatedAt } = quiz;
  return { id, title, status, updatedAt, questionCount: 1, ...over };
};
const hosting: Handlers = {
  ...loggedIn,
  'GET /api/quizzes': () => ({ body: [summary()] }),
  'GET /api/quizzes/q1': () => ({ body: quiz }),
  'POST /api/games': () => ({ status: 201, body: { gameId: GAME, code: '123456' } }),
};
const commands = Object.fromEntries(
  ['lobby:lock', 'player:kick', 'game:start', 'question:close', 'question:next', 'game:end'].map(
    (event) => [event, () => ok()],
  ),
) as Replies;

function open(path: string, replies: Replies = {}, handlers: Handlers = {}) {
  const { host, create } = fakeSockets({
    'host:attach': () => ok({ snapshot: hostSnapshot() }),
    ...commands,
    ...replies,
  });
  host.autoOpen = true;
  const view = renderApp(path, { ...hosting, ...handlers }, { createSocket: create });
  const receive = (event: string, payload: unknown) =>
    act(() => void host.emit(event, structuredClone(payload)));
  return { ...view, host, receive };
}
async function controlling(snapshot: HostSnapshot, replies: Replies = {}) {
  const view = open(`/host/${GAME}`, {
    'host:attach': () => ok({ snapshot }),
    ...replies,
  });
  await screen.findByText('123 456');
  return view;
}
const button = (name: string) => screen.findByRole<HTMLButtonElement>('button', { name });
const confirmWith = (answer: boolean) => {
  const confirm = vi.fn(() => answer);
  vi.stubGlobal('confirm', confirm);
  return confirm;
};
afterEach(() => void vi.restoreAllMocks());

describe('hosting from the dashboard', () => {
  it('creates one game on a double click and opens it', async () => {
    const { calls } = open('/dashboard');
    const host = await button('Host Geography');
    act(() => {
      host.click();
      host.click();
    });
    expect(await screen.findByText('123 456')).toBeTruthy();
    expect(calls.filter((c) => c.key === 'POST /api/games')).toEqual([
      { key: 'POST /api/games', body: { quizId: 'q1' } },
    ]);
  });

  it('is not offered for drafts', async () => {
    open(
      '/dashboard',
      {},
      { 'GET /api/quizzes': () => ({ body: [summary({ status: 'draft' })] }) },
    );
    await button('Duplicate Geography');
    expect(screen.queryByRole('button', { name: 'Host Geography' })).toBeNull();
  });

  it('says what went wrong, and can be tried again', async () => {
    const failing = { status: 409, body: { ok: false, code: 'CONFLICT', message: 'Try later' } };
    const { user, calls } = open('/dashboard', {}, { 'POST /api/games': () => failing });
    await user.click(await button('Host Geography'));
    expect((await screen.findByRole('alert')).textContent).toBe('Try later');
    await user.click(await button('Host Geography'));
    await waitFor(() => expect(count(calls, 'POST /api/games')).toBe(2));
  });
});

describe('hosting from the editor', () => {
  const edit = async () => {
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Maps' } });
  };

  it('saves first', async () => {
    const { user, calls } = open(
      '/quizzes/q1/edit',
      {},
      { 'PATCH /api/quizzes/q1': () => ({ body: { ...quiz, title: 'Maps' } }) },
    );
    await edit();
    await user.click(await button('Host'));
    await screen.findByText('123 456');
    const writes = calls.map((c) => c.key).filter((key) => !key.startsWith('GET'));
    expect(writes).toEqual(['PATCH /api/quizzes/q1', 'POST /api/games']);
  });

  it.each([
    ['saving fails', { status: 500, body: {} }, 'could not be saved'],
    ['the quiz became a draft', { body: { ...quiz, status: 'draft' } }, 'Moved back to draft'],
  ])('does not start when %s', async (_name, reply, message) => {
    const { user, calls } = open('/quizzes/q1/edit', {}, { 'PATCH /api/quizzes/q1': () => reply });
    await edit();
    await user.click(await button('Host'));
    expect((await screen.findByRole('alert')).textContent).toContain(message);
    expect(count(calls, 'POST /api/games')).toBe(0);
  });
});

describe('the lobby', () => {
  it('shows the players and starts the game', async () => {
    const { user, host, receive } = await controlling(hostSnapshot());
    receive('lobby:update', {
      count: 2,
      locked: false,
      hostConnected: true,
      players: [
        { id: 'p1', nickname: 'Ana', connected: true },
        { id: 'p2', nickname: 'Bob', connected: false },
      ],
    });
    const players = within(await screen.findByRole('list', { name: 'Players' }));
    const [ana, bob] = players.getAllByRole('listitem');
    expect(ana?.textContent).not.toContain('disconnected');
    expect(bob?.textContent).toContain('disconnected');
    expect(screen.getByText('2 players')).toBeTruthy();
    const projector = screen.getByRole('link', { name: 'Open projector' });
    expect(projector.getAttribute('href')).toBe(`/projector/${GAME}`);
    expect(projector.getAttribute('target')).toBe('_blank');
    await user.click(await button('Start game'));
    expect(host.payloads('game:start')).toEqual([{ gameId: GAME }]);
  });

  it('cannot start without players', async () => {
    await controlling(hostSnapshot({ players: [], playerCount: 0 }));
    expect((await button('Start game')).disabled).toBe(true);
  });

  it('locks and unlocks', async () => {
    const { user, host } = await controlling(hostSnapshot());
    await user.click(await button('Lock room'));
    act(() => {
      const update = { count: 1, locked: true, hostConnected: true, players: [] };
      host.emit('lobby:update', update);
    });
    await user.click(await button('Unlock room'));
    expect(host.payloads('lobby:lock')).toEqual([
      { gameId: GAME, locked: true },
      { gameId: GAME, locked: false },
    ]);
  });

  it('asks before removing a player', async () => {
    const { user, host } = await controlling(hostSnapshot());
    const confirm = confirmWith(false);
    await user.click(await button('Remove Ana'));
    expect(confirm).toHaveBeenCalledOnce();
    expect(host.payloads('player:kick')).toEqual([]);
    confirm.mockReturnValue(true);
    await user.click(await button('Remove Ana'));
    expect(host.payloads('player:kick')).toEqual([{ gameId: GAME, playerId: 'p1' }]);
  });
});

describe('a question', () => {
  it('shows progress and can be closed early', async () => {
    const { user, host, receive } = await controlling(hostSnapshot());
    receive('question:show', publicQuestion({ qIndex: 1 }));
    receive('question:progress', { qIndex: 1, answered: 3, total: 5 });
    expect(await screen.findByText('Capital of France?')).toBeTruthy();
    expect(screen.getByText('3 of 5 answered')).toBeTruthy();
    expect((await button('Next question')).disabled).toBe(true);
    await user.click(await button('Close now'));
    expect(host.payloads('question:close')).toEqual([{ gameId: GAME, qIndex: 1 }]);
  });

  it('does not count down before the players can answer', async () => {
    const { receive } = await controlling(hostSnapshot());
    receive(
      'question:show',
      publicQuestion({ startsAt: Date.now() + 700, endsAt: Date.now() + 5700 }),
    );
    expect(await screen.findByText('Get ready')).toBeTruthy();
    expect(screen.queryByRole('timer')).toBeNull();
    expect((await screen.findByRole('timer')).textContent).toBe('5');
  });

  it('names the same question on a double click on Next', async () => {
    const { host } = await controlling(
      hostSnapshot({ ...asking(), phase: 'REVEAL', reveal: reveal(0) }),
    );
    const next = await button('Next question');
    act(() => {
      next.click();
      next.click();
    });
    await waitFor(() => expect(host.payloads('question:next')).toHaveLength(2));
    expect(host.payloads('question:next')).toEqual([
      { gameId: GAME, qIndex: 0 },
      { gameId: GAME, qIndex: 0 },
    ]);
  });

  it('closes with a double click without skipping the reveal', async () => {
    const { host, receive } = await controlling(hostSnapshot(asking()));
    const close = await button('Close now');
    act(() => close.click());
    receive('question:reveal', reveal(0));
    // The second click lands on the same place.
    expect(close.isConnected && close.textContent === 'Close now').toBe(true);
    act(() => close.click());
    expect(host.payloads('question:next')).toEqual([]);
  });

  it('shows the leaders after the reveal, and announces the end', async () => {
    const top = [{ rank: 1, nickname: 'Bob', score: 1000 }];
    await controlling(
      hostSnapshot({ ...asking({ qIndex: 2 }), phase: 'REVEAL', reveal: reveal(2), top }),
    );
    const list = await screen.findByRole('list', { name: 'Leaderboard' });
    expect(list.textContent).toContain('Bob');
    expect(await button('Show podium')).toBeTruthy();
  });

  it('asks before ending the game', async () => {
    const { user, host } = await controlling(hostSnapshot(asking()));
    const confirm = confirmWith(false);
    await user.click(await button('End game'));
    expect(host.payloads('game:end')).toEqual([]);
    confirm.mockReturnValue(true);
    await user.click(await button('End game'));
    expect(host.payloads('game:end')).toEqual([{ gameId: GAME }]);
  });

  it('shows why a command was refused', async () => {
    const { user } = await controlling(hostSnapshot(), {
      'game:start': () => refuse('CONFLICT', 'Wait until someone has joined'),
    });
    await user.click(await button('Start game'));
    expect((await screen.findByRole('alert')).textContent).toBe('Wait until someone has joined');
  });

  it('disables the controls while reconnecting', async () => {
    const { host } = await controlling(hostSnapshot(asking()));
    act(() => host.drop());
    expect(await screen.findByText('Reconnecting…')).toBeTruthy();
    expect((await button('Close now')).disabled).toBe(true);
  });
});

describe('the end and errors', () => {
  it('shows the podium and the way home', async () => {
    const podium = [{ rank: 1, nickname: 'Bob', score: 5000 }];
    await controlling(hostSnapshot({ phase: 'ENDED', qIndex: 2, podium }));
    const list = await screen.findByRole('list', { name: 'Podium' });
    expect(list.textContent).toContain('Bob');
    const results = screen.getByRole('link', { name: 'See results' });
    expect(results.getAttribute('href')).toBe(`/games/${GAME}`);
    expect(screen.queryByText(/not saved/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Go to your quizzes' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'End game' })).toBeNull();
  });

  it('says when there is no such game', async () => {
    open(`/host/${GAME}`, { 'host:attach': () => refuse('NOT_FOUND') });
    expect(await screen.findByText('Game not found')).toBeTruthy();
  });

  it('asks for a refresh when the site is newer than the page', async () => {
    const { host } = await controlling(hostSnapshot());
    host.autoOpen = false;
    act(() => host.refuseConnection('PROTOCOL_MISMATCH'));
    expect(await screen.findByText('New version available — refresh')).toBeTruthy();
  });

  it('disconnects when the host leaves the page', async () => {
    const { host, unmount } = await controlling(hostSnapshot());
    unmount();
    expect(host.connected).toBe(false);
  });
});
