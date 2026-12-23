import type { HostSnapshot } from '@quizarena/shared';
import { act, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeSockets, ok, refuse } from './helpers/fakeSocket';
import { asking, GAME, hostSnapshot, publicQuestion, reveal } from './helpers/game';
import { ana, loggedIn, loggedOut, renderApp, type Handlers } from './helpers/render';

const path = `/projector/${GAME}`;
function open(snapshot: HostSnapshot, handlers: Handlers = loggedIn) {
  const { host, create } = fakeSockets({ 'host:attach': () => ok({ snapshot }) });
  host.autoOpen = true;
  const view = renderApp(path, handlers, { createSocket: create });
  const receive = (event: string, payload: unknown) =>
    act(() => void host.emit(event, structuredClone(payload)));
  return { ...view, host, receive };
}
const revealed = (revealAt: number, over: Partial<HostSnapshot> = {}) =>
  hostSnapshot({
    ...asking(),
    phase: 'REVEAL',
    reveal: { ...reveal(0), revealAt },
    top: Array.from({ length: 10 }, (_, i) => ({
      rank: i + 1,
      nickname: `Player ${i + 1}`,
      score: 5000 - i * 100,
    })),
    ...over,
  });

describe('projector', () => {
  it('shows how to join', async () => {
    const { host, receive } = open(hostSnapshot());
    expect(await screen.findByText('123 456')).toBeTruthy();
    expect(screen.getByText(window.location.host)).toBeTruthy();
    const url = `${window.location.origin}/play/123456`;
    expect(screen.getByRole('img', { name: `QR code for ${url}` })).toBeTruthy();
    expect(screen.getByText('Ana')).toBeTruthy();
    receive('lobby:update', {
      count: 2,
      locked: true,
      hostConnected: true,
      players: ['Ana', 'Bob'].map((nickname) => ({ id: nickname, nickname, connected: true })),
    });
    expect(await screen.findByText('Bob')).toBeTruthy();
    expect(screen.getByText('2 players')).toBeTruthy();
    expect(screen.getByText('The room is locked')).toBeTruthy();
    expect(host.payloads('host:attach')).toEqual([{ gameId: GAME, role: 'projector' }]);
  });

  it('shows the options when the time starts', async () => {
    const { receive } = open(hostSnapshot());
    await screen.findByText('123 456');
    receive('question:show', publicQuestion({ startsAt: Date.now() + 700 }));
    expect(await screen.findByText('Capital of France?')).toBeTruthy();
    expect(screen.queryByText('Paris')).toBeNull();
    expect(await screen.findByText('Paris')).toBeTruthy();
    receive('question:progress', { qIndex: 0, answered: 3, total: 5 });
    expect(await screen.findByText('3 of 5 answered')).toBeTruthy();
    expect(screen.getByRole('timer')).toBeTruthy();
  });

  it('shows who answered what, and marks the right answer', async () => {
    open(revealed(Date.now()));
    const list = await screen.findByRole('list', { name: 'Answers' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((row) => /\d+$/.exec(row.textContent)?.[0])).toEqual(['3', '1', '0']);
    expect(within(rows[0] as HTMLElement).getByRole('img', { name: 'Right answer' })).toBeTruthy();
    expect(within(list).getAllByRole('img', { name: 'Right answer' })).toHaveLength(1);
    expect(screen.queryByRole('list', { name: 'Leaderboard' })).toBeNull();
  });

  it('then shows the top 10 in order', async () => {
    open(revealed(Date.now() - 60_000));
    const list = await screen.findByRole('list', { name: 'Leaderboard' });
    const names = within(list)
      .getAllByRole('listitem')
      .map((row) => /Player \d+?(?=[45],)/.exec(row.textContent)?.[0]);
    expect(names).toEqual(Array.from({ length: 10 }, (_, i) => `Player ${i + 1}`));
  });

  it('ends with the podium', async () => {
    const podium = [{ rank: 1, nickname: 'Bob', score: 5000 }];
    open(hostSnapshot({ phase: 'ENDED', qIndex: 2, podium }));
    expect((await screen.findByRole('list', { name: 'Podium' })).textContent).toContain('Bob');
  });

  it.each([
    ['the lobby', hostSnapshot()],
    ['a question', hostSnapshot(asking())],
    ['a reveal', revealed(Date.now())],
  ])('has no controls and no site header during %s', async (_name, snapshot) => {
    open(snapshot);
    await screen.findByRole('main', { name: 'Projector' });
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(screen.queryAllByRole('link')).toEqual([]);
    expect(screen.queryByText(ana.name, { selector: 'header *' })).toBeNull();
  });

  it('sends a logged-out host to the login page and back', async () => {
    const handlers: Handlers = {
      ...loggedOut,
      'POST /api/auth/login': () => {
        handlers['GET /api/auth/me'] = () => ({ body: ana });
        return { body: ana };
      },
    };
    const { user } = open(hostSnapshot(), handlers);
    await user.type(await screen.findByLabelText('Email'), ana.email);
    await user.type(screen.getByLabelText('Password'), 'long enough password');
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect(await screen.findByText('123 456')).toBeTruthy();
  });

  describe('a text that is too long for the screen', () => {
    /** Lays the page out as if its height only depended on the font size, which starts at 40 px. */
    function stubLayout(heightAt: (fontSize: number) => number) {
      const fontSize = () =>
        parseFloat(document.querySelector<HTMLElement>('[data-fit]')?.style.fontSize || '40');
      const real = window.getComputedStyle.bind(window);
      vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
        (el as HTMLElement).dataset.fit === undefined
          ? real(el, pseudo)
          : ({ fontSize: `${fontSize()}px` } as CSSStyleDeclaration),
      );
      vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockImplementation(() =>
        heightAt(fontSize()),
      );
      return fontSize;
    }
    afterEach(() => vi.restoreAllMocks());
    const lines = (count: number) => (fontSize: number) => count * fontSize;

    it.each([
      ['a question', () => hostSnapshot(asking())],
      ['a reveal', () => revealed(Date.now())],
    ])('gets smaller until %s fits, and no smaller', async (_name, snapshot) => {
      vi.stubGlobal('innerHeight', 720);
      const fontSize = stubLayout(lines(24)); // fits at 30 px
      open(snapshot());
      await screen.findByText('Capital of France?');
      expect(fontSize()).toBeLessThanOrEqual(30);
      expect(fontSize()).toBeGreaterThan(30 * 0.95);
    });

    it('stays readable, even if it then has to be scrolled', async () => {
      vi.stubGlobal('innerHeight', 720);
      const fontSize = stubLayout(lines(1000));
      open(hostSnapshot(asking()));
      await screen.findByText('Capital of France?');
      expect(fontSize()).toBe(20);
    });

    it('is measured again when the window changes', async () => {
      vi.stubGlobal('innerHeight', 720);
      const fontSize = stubLayout(lines(24));
      open(hostSnapshot(asking()));
      await screen.findByText('Capital of France?');
      expect(fontSize()).toBeLessThan(40);
      vi.stubGlobal('innerHeight', 1080);
      act(() => void window.dispatchEvent(new Event('resize')));
      expect(fontSize()).toBe(40);
    });
  });

  it('says when there is no such game', async () => {
    const { create, host } = fakeSockets({ 'host:attach': () => refuse('NOT_FOUND') });
    host.autoOpen = true;
    renderApp(path, loggedIn, { createSocket: create });
    expect(await screen.findByText('Game not found')).toBeTruthy();
  });
});
