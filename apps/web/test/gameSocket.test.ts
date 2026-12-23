import type { PlayerSnapshot } from '@quizarena/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attachHost,
  joinGame,
  leaveGame,
  nextQuestion,
  rejoinGame,
  submitAnswer,
} from '../src/game/gameThunks';
import { loadSeat, saveSeat } from '../src/game/seatStore';
import { api } from '../src/api/api';
import { createStore } from '../src/store';
import { fakeSockets, ok, refuse, type Replies } from './helpers/fakeSocket';
import { asking, CODE, GAME, hostSnapshot, playerSnapshot, reveal } from './helpers/game';
import {
  ana,
  loggedIn,
  loggedOut,
  offline,
  stubFetch,
  unauthorized,
  type Handlers,
} from './helpers/render';

const seat = { gameId: GAME, playerId: 'p1', rejoinToken: 'secret' };
const welcome: Replies = {
  'player:join': () => ok({ ...seat, snapshot: playerSnapshot() }),
  'player:rejoin': () => ok({ snapshot: playerSnapshot(asking()) }),
  'host:attach': () => ok({ snapshot: hostSnapshot() }),
};
function setup(replies: Replies = welcome) {
  const sockets = fakeSockets({ ...replies });
  sockets.play.autoOpen = true;
  sockets.host.autoOpen = true;
  const store = createStore({ createSocket: sockets.create });
  return { ...sockets, store, dispatch: store.dispatch, game: () => store.getState().game };
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('joining', () => {
  it('remembers the seat', async () => {
    const t = setup();
    const joining = t.dispatch(joinGame({ code: CODE, nickname: 'Ana' }));
    await wait(0);
    expect(await joining).toEqual({ ok: true, data: {} });
    expect(loadSeat(CODE)).toEqual(seat);
    expect(t.game().snapshot?.phase).toBe('LOBBY');
  });

  it('repeats a lost request with the same id', async () => {
    const t = setup({ 'player:join': () => 'lost' });
    const joining = t.dispatch(joinGame({ code: CODE, nickname: 'Ana' }));
    await wait(5000);
    t.play.replies = welcome;
    await wait(5000);
    expect(await joining).toMatchObject({ ok: true });
    const ids = t.play
      .payloads('player:join')
      .map((p) => (p as { clientMsgId: string }).clientMsgId);
    expect(ids.length).toBeGreaterThan(1);
    expect(new Set(ids).size).toBe(1);
  });

  it('reports a refusal at once, and a dead connection after three tries', async () => {
    const t = setup({ 'player:join': () => refuse('NICKNAME_TAKEN') });
    const refused = t.dispatch(joinGame({ code: CODE, nickname: 'Ana' }));
    await wait(0);
    expect(await refused).toMatchObject({ ok: false, code: 'NICKNAME_TAKEN' });
    expect(t.play.payloads('player:join')).toHaveLength(1);
    t.play.replies = {};
    const dead = t.dispatch(joinGame({ code: CODE, nickname: 'Ana' }));
    await wait(16_000);
    expect(await dead).toMatchObject({ ok: false });
    expect(t.play.payloads('player:join')).toHaveLength(4);
  });

  it('works without storage', async () => {
    const t = setup();
    const broken = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const joining = t.dispatch(joinGame({ code: CODE, nickname: 'Ana' }));
    await wait(0);
    expect(await joining).toMatchObject({ ok: true });
    t.play.drop();
    t.play.open();
    await wait(0);
    expect(t.play.payloads('player:rejoin')).toHaveLength(1);
    broken.mockRestore();
  });
});

describe('reconnecting', () => {
  async function joined(replies: Replies = {}) {
    const t = setup({ ...welcome, ...replies });
    void t.dispatch(joinGame({ code: CODE, nickname: 'Ana' }));
    await wait(0);
    t.play.sent = [];
    return t;
  }

  it('takes the seat back before anything else is sent', async () => {
    const t = await joined({ 'answer:submit': () => ok({ accepted: true }) });
    t.play.emit('question:show', asking().question);
    t.play.drop();
    void t.dispatch(submitAnswer(['a']));
    await wait(100);
    expect(t.play.sent).toEqual([]);
    t.play.open();
    await wait(0);
    expect(t.play.sent.map((s) => s.event)).toEqual(['player:rejoin', 'answer:submit']);
    expect(t.play.payloads('player:rejoin')).toEqual([
      { code: CODE, playerId: 'p1', rejoinToken: 'secret' },
    ]);
    expect((t.game().snapshot as PlayerSnapshot).me.answer).toEqual(['a']);
  });

  it('does not let an old snapshot undo newer events', async () => {
    let answer: (value: ReturnType<typeof ok>) => void = () => {};
    const t = await joined({
      'player:rejoin': () => new Promise((resolve) => (answer = resolve)),
    });
    t.play.drop();
    t.play.open();
    await wait(0);
    t.play.emit('question:show', asking().question);
    t.play.emit('question:reveal', reveal(0));
    answer(ok({ snapshot: playerSnapshot(asking()) }));
    await wait(0);
    expect(t.game().snapshot?.phase).toBe('REVEAL');
  });

  it.each([
    ['KICKED', 'KICKED'],
    ['NOT_FOUND', 'REJOIN_FAILED'],
  ])('gives the seat up when the server says %s', async (code, notice) => {
    const t = await joined({ 'player:rejoin': () => refuse(code) });
    t.play.drop();
    t.play.open();
    await wait(0);
    expect(t.game().notice).toBe(notice);
    expect(loadSeat(CODE)).toBeNull();
    t.play.drop();
    t.play.open();
    await wait(0);
    expect(t.play.payloads('player:rejoin')).toHaveLength(1);
  });

  it('tries again when the reply is lost', async () => {
    const t = await joined({ 'player:rejoin': () => 'lost' });
    t.play.drop();
    t.play.open();
    await wait(4000);
    t.play.replies = welcome;
    await wait(2000);
    expect(t.game().snapshot?.phase).toBe('QUESTION');
  });

  it('stops after being kicked', async () => {
    const t = await joined();
    t.play.emit('player:kicked', {});
    expect(t.game().notice).toBe('KICKED');
    expect(loadSeat(CODE)).toBeNull();
    t.play.drop();
    t.play.open();
    await wait(0);
    expect(t.play.sent).toEqual([]);
  });

  it('asks for the current state when the phone wakes up', async () => {
    const t = await joined();
    document.dispatchEvent(new Event('visibilitychange'));
    await wait(0);
    expect(t.game().snapshot?.phase).toBe('QUESTION');
  });

  it('replaces a connection that died while the phone slept', async () => {
    const t = await joined({ 'player:rejoin': () => 'lost' });
    document.dispatchEvent(new Event('visibilitychange'));
    await wait(2900);
    t.play.replies = welcome;
    t.play.connect.mockClear();
    await wait(200);
    expect(t.play.disconnect).toHaveBeenCalled();
    expect(t.play.connect).toHaveBeenCalledTimes(1);
    await wait(0);
    expect(t.game().snapshot?.phase).toBe('QUESTION');
  });
});

describe('coming back later', () => {
  it('uses the saved seat', async () => {
    saveSeat(CODE, seat);
    const t = setup();
    void t.dispatch(rejoinGame(CODE));
    await wait(0);
    expect(t.game().snapshot?.phase).toBe('QUESTION');
  });

  it('ignores a damaged seat', () => {
    localStorage.setItem(`quizarena:seat:${CODE}`, '{"gameId":5}');
    expect(loadSeat(CODE)).toBeNull();
    localStorage.setItem(`quizarena:seat:${CODE}`, 'not json');
    expect(loadSeat(CODE)).toBeNull();
  });

  it('forgets everything on leaving', async () => {
    const t = setup();
    void t.dispatch(joinGame({ code: CODE, nickname: 'Ana' }));
    await wait(0);
    t.dispatch(leaveGame());
    expect(t.game().snapshot).toBeNull();
    expect(t.play.disconnect).toHaveBeenCalled();
    expect(loadSeat(CODE)).toEqual(seat); // for coming back
  });
});

describe('the host', () => {
  const attach = (t: ReturnType<typeof setup>) =>
    t.dispatch(attachHost({ gameId: GAME, role: 'control' }));

  it('attaches, and names the current question in commands', async () => {
    const t = setup({ ...welcome, 'question:next': () => ok() });
    attach(t);
    await wait(0);
    t.host.emit('question:show', asking({ qIndex: 1 }).question);
    t.host.emit('question:reveal', reveal(1));
    void t.dispatch(nextQuestion());
    await wait(0);
    expect(t.host.payloads('question:next')).toEqual([{ gameId: GAME, qIndex: 1 }]);
  });

  it('says when the game does not exist', async () => {
    const t = setup({ 'host:attach': () => refuse('NOT_FOUND') });
    attach(t);
    await wait(0);
    expect(t.game().notice).toBe('NOT_FOUND');
  });

  it('closes the player connection', async () => {
    const t = setup();
    void t.dispatch(joinGame({ code: CODE, nickname: 'Ana' }));
    await wait(0);
    attach(t);
    await wait(0);
    expect(t.play.disconnect).toHaveBeenCalled();
    expect(t.game().snapshot).toHaveProperty('players');
  });

  describe('whose login has expired', () => {
    it('gets it renewed once and connects again', async () => {
      let me = 0;
      const calls = stubFetch({
        'GET /api/auth/me': () => ((me += 1) === 1 ? unauthorized : { body: ana }),
        'POST /api/auth/refresh': () => ({ status: 204 }),
      });
      const t = setup();
      t.host.autoOpen = false;
      attach(t);
      t.host.refuseConnection('UNAUTHORIZED');
      t.host.autoOpen = true;
      await wait(10);
      expect(calls.map((c) => c.key)).toEqual([
        'GET /api/auth/me',
        'POST /api/auth/refresh',
        'GET /api/auth/me',
      ]);
      expect(t.game().snapshot).not.toBeNull();
    });

    it('is not asked for ever when the socket stays refused', async () => {
      const calls = stubFetch(loggedIn);
      const t = setup();
      t.host.autoOpen = false;
      attach(t);
      t.host.refuseConnection('UNAUTHORIZED');
      await wait(10);
      t.host.refuseConnection('UNAUTHORIZED');
      await wait(60_000);
      expect(calls).toHaveLength(1);
      expect(t.store.getState().connection).toMatchObject({
        status: 'error',
        lastError: 'UNAUTHORIZED',
      });
    });

    it('is logged out when the login cannot be renewed', async () => {
      stubFetch(loggedOut);
      const t = setup();
      t.host.autoOpen = false;
      attach(t);
      t.host.connect.mockClear();
      t.host.refuseConnection('UNAUTHORIZED');
      await wait(60_000);
      expect(t.host.connect).not.toHaveBeenCalled();
    });

    it('gets it renewed after an outage, although who they are is known already', async () => {
      const handlers: Handlers = { ...loggedIn };
      stubFetch(handlers);
      const t = setup();
      await t.dispatch(api.endpoints.getMe.initiate());
      t.host.autoOpen = false;
      attach(t);
      handlers['GET /api/auth/me'] = offline;
      t.host.refuseConnection('UNAUTHORIZED');
      await wait(10);
      // Still refused, because nothing was renewed.
      t.host.refuseConnection('UNAUTHORIZED');
      await wait(10);
      expect(t.store.getState().connection.status).toBe('reconnecting');
      handlers['GET /api/auth/me'] = () => ({ body: ana });
      t.host.autoOpen = true;
      await wait(3000);
      expect(t.game().snapshot).not.toBeNull();
    });

    it('keeps trying while the API is unreachable', async () => {
      stubFetch({ 'GET /api/auth/me': offline });
      const t = setup();
      t.host.autoOpen = false;
      attach(t);
      t.host.connect.mockClear();
      t.host.refuseConnection('UNAUTHORIZED');
      await wait(3000);
      expect(t.host.connect).toHaveBeenCalled();
    });
  });
});
