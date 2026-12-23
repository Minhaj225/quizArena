import type { PlayerSnapshot } from '@quizarena/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveSeat } from '../src/game/seatStore';
import { fakeSockets, ok, refuse, type Replies } from './helpers/fakeSocket';
import { asking, CODE, GAME, playerSnapshot, publicQuestion, result, reveal } from './helpers/game';
import { count, renderApp, type Reply } from './helpers/render';

const seat = { gameId: GAME, playerId: 'p1', rejoinToken: 'secret' };
const room = (over: object = {}): Reply => ({
  body: { exists: true, locked: false, phase: 'LOBBY', ...over },
});

function open(path: string, replies: Replies = {}, roomReply = room()) {
  const { play, create } = fakeSockets({
    'player:join': () => ok({ ...seat, snapshot: playerSnapshot() }),
    'answer:submit': () => ok({ accepted: true }),
    ...replies,
  });
  play.autoOpen = true;
  const handlers = { [`GET /api/rooms/${CODE}`]: () => roomReply };
  const view = renderApp(path, handlers, { createSocket: create });
  /** An event from the server. */
  const receive = (event: string, payload: unknown) =>
    act(() => void play.emit(event, structuredClone(payload)));
  return { ...view, play, receive };
}
/** Opens the page as a player who is in the game already. */
async function playing(snapshot: PlayerSnapshot, replies: Replies = {}) {
  saveSeat(CODE, seat);
  const view = open(`/play/${CODE}`, { 'player:rejoin': () => ok({ snapshot }), ...replies });
  await screen.findByText('Ana');
  return view;
}
const option = (name: string) => screen.findByRole('button', { name });
const text = (value: string | RegExp) => screen.findByText(value);

const vibrate = vi.fn();
beforeEach(() => {
  vibrate.mockClear();
  Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true });
});
afterEach(() => void vi.useRealTimers());

describe('joining', () => {
  it('goes from the landing page to the lobby', async () => {
    const { user, play } = open('/');
    await user.type(screen.getByLabelText('Game code'), '123 456');
    await user.click(screen.getByRole('button', { name: 'Join' }));
    await user.type(await screen.findByLabelText('Nickname'), 'Ana');
    await user.click(screen.getByRole('button', { name: 'Join game' }));
    expect(await text("You're in")).toBeTruthy();
    expect(screen.getByText('Ana')).toBeTruthy();
    expect(play.payloads('player:join')).toMatchObject([{ code: CODE, nickname: 'Ana' }]);
  });

  it('needs six digits', async () => {
    const { user, calls } = open('/play');
    await user.type(screen.getByLabelText('Game code'), '12345');
    await user.click(screen.getByRole('button', { name: 'Join' }));
    expect(await text('A game code has 6 digits')).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('says when there is no such game, and checks again on request', async () => {
    const { user, calls } = open(`/play/${CODE}`, {}, room({ exists: false, phase: null }));
    expect(await text(`No game with code ${CODE}`)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(count(calls, `GET /api/rooms/${CODE}`)).toBe(2));
    expect(screen.getByLabelText('Game code')).toBeTruthy();
  });

  it('says when the room is locked', async () => {
    open(`/play/${CODE}`, {}, room({ locked: true }));
    expect(await text('The host has locked this room')).toBeTruthy();
  });

  it('says when the server cannot be reached', async () => {
    open(`/play/${CODE}`, {}, { status: 500, body: {} });
    expect((await screen.findByRole('alert')).textContent).toContain('Something went wrong');
  });

  it.each(['NICKNAME_TAKEN', 'NICKNAME_REJECTED'])('shows %s next to the field', async (code) => {
    const { user, play } = open(`/play/${CODE}`, {
      'player:join': () => refuse(code, 'Pick another'),
    });
    const field = await screen.findByLabelText('Nickname');
    await user.type(field, 'Ana{Enter}');
    expect(await text('Pick another')).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    play.replies['player:join'] = () => ok({ ...seat, snapshot: playerSnapshot() });
    await user.type(field, '2{Enter}');
    expect(await text("You're in")).toBeTruthy();
  });

  it('joins once on a double click', async () => {
    const { user, play } = open(`/play/${CODE}`);
    await user.type(await screen.findByLabelText('Nickname'), 'Ana');
    const button = screen.getByRole('button', { name: 'Join game' });
    act(() => {
      button.click();
      button.click();
    });
    await text("You're in");
    expect(play.payloads('player:join')).toHaveLength(1);
  });
});

describe('a question', () => {
  it('shows the options only when the time starts', async () => {
    const { receive } = await playing(playerSnapshot());
    receive('question:show', publicQuestion({ startsAt: Date.now() + 700 }));
    expect(await text('Capital of France?')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Paris' })).toBeNull();
    expect(await option('Paris')).toBeTruthy();
    expect(screen.getByText('Question 1 of 3')).toBeTruthy();
  });

  it('sends one answer, also on a double tap', async () => {
    const { play } = await playing(playerSnapshot(asking()), {
      'answer:submit': () => 'lost',
    });
    const paris = await option('Paris');
    act(() => {
      paris.click();
      paris.click();
    });
    (await option('Rome')).click();
    expect(play.payloads('answer:submit')).toMatchObject([
      { gameId: GAME, qIndex: 0, optionIds: ['a'] },
    ]);
  });

  it('confirms the answer', async () => {
    const { user } = await playing(playerSnapshot(asking()));
    await user.click(await option('Paris'));
    expect(await text('Answer locked in — waiting for others')).toBeTruthy();
    expect((await option('Paris')).getAttribute('aria-pressed')).toBe('true');
    expect(await option('Rome')).toHaveProperty('disabled', true);
  });

  it('sends several options together', async () => {
    const { user, play } = await playing(playerSnapshot(asking({ type: 'multi' })));
    expect(await option('Send answer')).toHaveProperty('disabled', true);
    await user.click(await option('Oslo'));
    await user.click(await option('Rome'));
    await user.click(await option('Paris'));
    await user.click(await option('Rome')); // changed their mind
    expect(play.payloads('answer:submit')).toEqual([]);
    await user.click(await option('Send answer'));
    expect(play.payloads('answer:submit')).toMatchObject([{ optionIds: ['c', 'a'] }]);
  });

  it('forgets the selection of the previous question', async () => {
    const { user, receive } = await playing(playerSnapshot(asking({ type: 'multi' })));
    await user.click(await option('Oslo'));
    receive('question:reveal', reveal(0));
    receive('question:show', publicQuestion({ qIndex: 1, type: 'multi' }));
    await text('Question 2 of 3');
    expect((await option('Oslo')).getAttribute('aria-pressed')).toBe('false');
  });

  it('can be answered again after a refusal', async () => {
    const { user, play } = await playing(playerSnapshot(asking()), {
      'answer:submit': () => refuse('RATE_LIMITED', 'Too fast'),
    });
    await user.click(await option('Paris'));
    expect((await screen.findByRole('alert')).textContent).toBe('Too fast');
    await user.click(await option('Rome'));
    expect(play.payloads('answer:submit')).toHaveLength(2);
  });

  it('is over when the time is up', async () => {
    await playing(playerSnapshot(asking({ endsAt: Date.now() + 700 })));
    await option('Paris');
    expect(await text("Time's up")).toBeTruthy();
    expect(await option('Paris')).toHaveProperty('disabled', true);
  });

  it('announces 10 and 5 seconds, and not every second', async () => {
    await playing(playerSnapshot(asking({ endsAt: Date.now() + 10_300 })));
    const live = await screen.findByTestId('countdown-announcement');
    expect(live.textContent).toBe('');
    await waitFor(() => expect(live.textContent).toBe('10 seconds left'));
    await waitFor(() => expect(live.textContent).toBe(''), { timeout: 2000 });
  });

  it('is skipped by someone who joined during it', async () => {
    const { receive } = await playing(playerSnapshot(asking(), { canAnswer: false }));
    expect(await text('Wait for the next question')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Paris' })).toBeNull();
    receive('question:reveal', reveal(0));
    expect(await text('Wait for the next question')).toBeTruthy();
    receive('question:show', publicQuestion({ qIndex: 1 }));
    expect(await option('Paris')).toBeTruthy();
  });

  it('shows the earlier answer after a reload', async () => {
    await playing(playerSnapshot(asking(), { answer: ['b'] }));
    expect((await option('Rome')).getAttribute('aria-pressed')).toBe('true');
    expect(await text('Answer locked in — waiting for others')).toBeTruthy();
  });
});

describe('the result', () => {
  it('shows points, streak and rank', async () => {
    const { receive } = await playing(playerSnapshot({ ...asking(), playerCount: 14 }));
    receive('question:reveal', reveal(0));
    receive('player:result', result({ streak: 3 }));
    expect(await text('Correct')).toBeTruthy();
    expect(screen.getByText('+900')).toBeTruthy();
    expect(screen.getByText('3 in a row')).toBeTruthy();
    expect(screen.getByText('Rank 2 of 14')).toBeTruthy();
    expect(vibrate).toHaveBeenCalledTimes(1);
  });

  it.each([
    [['b'], 'Wrong'],
    [null, 'No answer'],
  ])('with the answer %j says %s, and what was right', async (answer, headline) => {
    const wrong = result({ correct: false, points: 0, streak: 0, totalScore: 0 });
    await playing(
      playerSnapshot(
        { ...asking(), phase: 'REVEAL', reveal: reveal(0) },
        { answer, result: wrong },
      ),
    );
    expect(await text(headline)).toBeTruthy();
    expect(screen.getByText('Right answer: Paris')).toBeTruthy();
  });

  it('is read out, together with the next question', async () => {
    const { receive } = await playing(playerSnapshot({ ...asking(), playerCount: 14 }));
    // The same element all the time: a new one that arrives with its text is often not read.
    const live = screen.getByTestId('game-announcement');
    expect(live.getAttribute('role')).toBe('status');
    receive('question:reveal', reveal(0));
    receive('player:result', result());
    expect(live.textContent).toBe('Correct, 900 points. Rank 2 of 14.');
    receive('question:show', publicQuestion({ qIndex: 1 }));
    expect(live.textContent).toBe('Question 2 of 3: Capital of France?');
    receive('question:reveal', reveal(1));
    receive('player:result', result({ qIndex: 1, correct: false, points: 0 }));
    expect(live.textContent).toBe('No answer. Right answer: Paris. Rank 2 of 14.');
    expect(live.isConnected).toBe(true);
  });

  it('tells when the host is missing', async () => {
    const { receive } = await playing(playerSnapshot({ ...asking(), phase: 'REVEAL' }));
    expect(screen.queryByText('Waiting for the host…')).toBeNull();
    receive('lobby:update', { count: 1, locked: false, hostConnected: false });
    expect(await text('Waiting for the host…')).toBeTruthy();
  });
});

describe('interruptions', () => {
  it('locks the answers while reconnecting', async () => {
    const { play } = await playing(playerSnapshot(asking()));
    await option('Paris');
    act(() => play.drop());
    expect(await text('Reconnecting…')).toBeTruthy();
    expect(await option('Paris')).toHaveProperty('disabled', true);
    act(() => play.open());
    expect(await text('Back online')).toBeTruthy();
    expect(await option('Paris')).toHaveProperty('disabled', false);
    await waitFor(() => expect(screen.queryByText('Back online')).toBeNull(), { timeout: 3500 });
  });

  it('says so when kicked, without a way back in', async () => {
    const { receive } = await playing(playerSnapshot());
    receive('player:kicked', {});
    expect(await text('You were removed by the host')).toBeTruthy();
    expect(screen.queryByLabelText('Nickname')).toBeNull();
  });

  it('offers to join again when the seat is gone', async () => {
    saveSeat(CODE, seat);
    const { user } = open(`/play/${CODE}`, { 'player:rejoin': () => refuse('NOT_FOUND') });
    expect(await text("We couldn't get you back in")).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Join again' }));
    expect(await screen.findByLabelText('Nickname')).toBeTruthy();
  });

  it('asks for a refresh when the site is newer than the page', async () => {
    saveSeat(CODE, seat);
    const { play } = open(`/play/${CODE}`);
    play.autoOpen = false;
    act(() => play.refuseConnection('PROTOCOL_MISMATCH'));
    expect(await text('New version available — refresh')).toBeTruthy();
  });

  it('disconnects when the player leaves the page', async () => {
    const { play, unmount } = await playing(playerSnapshot());
    unmount();
    expect(play.connected).toBe(false);
  });
});

describe('the end', () => {
  it('shows the podium and the own place, also after a reload', async () => {
    const podium = [
      { rank: 1, nickname: 'Bob', score: 5000 },
      { rank: 2, nickname: 'Cem', score: 4000 },
      { rank: 3, nickname: 'Dia', score: 3000 },
    ];
    const ended = { phase: 'ENDED' as const, qIndex: 2, podium, playerCount: 14 };
    await playing(playerSnapshot(ended, { rank: 7, score: 1234 }));
    const list = await screen.findByRole('list', { name: 'Podium' });
    expect(within(list).getAllByRole('listitem')[0]?.textContent).toContain('Bob');
    expect(screen.getByText('Rank 7 of 14')).toBeTruthy();
    expect(screen.getByText('1,234 points')).toBeTruthy();
  });

  const podium = ['Bob', 'Cem', 'Dia'].map((nickname, i) => ({
    ...{ rank: i + 1, nickname, score: 5000 - i * 1000 },
  }));
  const over = (count: number) =>
    playerSnapshot(
      { phase: 'ENDED', qIndex: 2, podium: podium.slice(0, count), playerCount: 14 },
      { rank: 7 },
    );
  const visible = (text: string) => {
    for (let el: HTMLElement | null = screen.getByText(text); el; el = el.parentElement) {
      if (el.style.opacity !== '' && Number(el.style.opacity) < 1) return false;
    }
    return true;
  };

  it('builds the podium from the last place up, and only then shows the own rank', async () => {
    await playing(over(3));
    const list = await screen.findByRole('list', { name: 'Podium' });
    // Everything is there from the start for screen readers, best first.
    const texts = within(list)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(texts).toEqual(['Bob15,000', 'Cem24,000', 'Dia33,000']);
    const all = ['Dia', 'Cem', 'Bob', 'Rank 7 of 14'];
    expect(all.map(visible)).toEqual([false, false, false, false]);
    for (const [i, text] of all.entries()) {
      await waitFor(() => expect(visible(text)).toBe(true), { timeout: 3500, interval: 20 });
      expect(all.slice(i + 1).map(visible)).toEqual(all.slice(i + 1).map(() => false));
    }
  }, 10_000);

  it.each([0, 1, 2, 3])('shows a podium of %i at once when motion is unwanted', async (count) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
    }));
    await playing(over(count));
    const list = await screen.findByRole('list', { name: 'Podium' });
    expect(within(list).queryAllByRole('listitem')).toHaveLength(count);
    const names = podium.slice(0, count).map(({ nickname }) => nickname);
    expect([...names, 'Rank 7 of 14'].filter((text) => !visible(text))).toEqual([]);
  });

  it.each([0, 1, 2])('finishes a podium of %i sooner', async (count) => {
    await playing(over(count));
    await screen.findByRole('list', { name: 'Podium' });
    await waitFor(() => expect(visible('Rank 7 of 14')).toBe(true), { timeout: 2300 });
  });
});
