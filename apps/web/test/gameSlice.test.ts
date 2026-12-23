import type { HostSnapshot, PlayerSnapshot } from '@quizarena/shared';
import { describe, expect, it } from 'vitest';
import { gameActions as actions, gameReducer } from '../src/game/gameSlice';
import {
  asking,
  GAME,
  hostSnapshot,
  playerSnapshot,
  publicQuestion,
  result,
  reveal,
} from './helpers/game';

type Action = Parameters<typeof gameReducer>[1];
const run = (...list: Action[]) =>
  list.reduce(gameReducer, gameReducer(undefined, { type: 'init' }));
const player = (...list: Action[]) => {
  const state = run(actions.snapshotReceived(playerSnapshot()), ...list);
  return { ...state, snapshot: state.snapshot as PlayerSnapshot };
};
const host = (...list: Action[]) => {
  const state = run(actions.snapshotReceived(hostSnapshot()), ...list);
  return { ...state, snapshot: state.snapshot as HostSnapshot };
};
const show = (qIndex: number) => actions.questionShown(publicQuestion({ qIndex }));

describe('gameSlice', () => {
  it('follows a game', () => {
    const asked = player(show(0));
    expect(asked.snapshot).toMatchObject({ phase: 'QUESTION', qIndex: 0, reveal: null });
    const revealed = player(
      show(0),
      actions.questionRevealed(reveal(0)),
      actions.leaderboardUpdated({
        qIndex: 0,
        top: [{ rank: 1, nickname: 'Bob', score: 1000 }],
        revealAt: 1,
      }),
      actions.resultReceived(result()),
    );
    expect(revealed.snapshot).toMatchObject({
      phase: 'REVEAL',
      question: { qIndex: 0 },
      reveal: { correctOptionIds: ['a'] },
      top: [{ nickname: 'Bob' }],
      me: { score: 900, rank: 2, streak: 1, result: { points: 900 } },
    });
    const podium = [{ rank: 1, nickname: 'Bob', score: 1000 }];
    const ended = player(show(0), actions.gameEnded({ gameId: GAME, podium }));
    expect(ended.snapshot).toMatchObject({ phase: 'ENDED', podium, question: null });
  });

  it('starts each question without an answer', () => {
    const state = player(
      show(0),
      actions.answerSent(['a']),
      actions.answerAccepted(),
      actions.questionRevealed(reveal(0)),
      actions.resultReceived(result()),
      show(1),
    );
    expect(state.snapshot.me).toMatchObject({ answer: null, result: null, canAnswer: true });
    expect(state.pendingAnswer).toBeNull();
  });

  it('never goes back', () => {
    const old = actions.snapshotReceived(playerSnapshot(asking({ qIndex: 0 })));
    expect(player(show(0), actions.questionRevealed(reveal(0)), old).snapshot.phase).toBe('REVEAL');
    expect(player(show(1), show(0)).snapshot.qIndex).toBe(1);
    expect(player(show(1), actions.questionRevealed(reveal(0))).snapshot.phase).toBe('QUESTION');
    expect(player(show(1), actions.resultReceived(result())).snapshot.me.score).toBe(0);
    expect(player(actions.gameEnded({ gameId: GAME, podium: [] }), show(2)).snapshot.phase).toBe(
      'ENDED',
    );
  });

  it('keeps the answer when a message is repeated', () => {
    const state = player(show(0), actions.answerSent(['a']), actions.answerAccepted(), show(0));
    expect(state.snapshot.me.answer).toEqual(['a']);
  });

  it('takes a snapshot of the same moment, because it may know more', () => {
    const snapshot = playerSnapshot(asking(), { answer: ['b'] });
    const state = player(show(0), actions.snapshotReceived(snapshot));
    expect(state.snapshot.me.answer).toEqual(['b']);
  });

  it('does not forget a confirmed answer because of a slightly older snapshot', () => {
    const state = player(
      show(0),
      actions.answerSent(['a']),
      actions.answerAccepted(),
      actions.snapshotReceived(playerSnapshot(asking())),
    );
    expect(state.snapshot.me.answer).toEqual(['a']);
  });

  it('catches up on events that overtook the first snapshot', () => {
    const state = run(
      show(0),
      actions.questionRevealed(reveal(0)),
      actions.resultReceived(result()),
      actions.snapshotReceived(playerSnapshot()),
    );
    expect(state.snapshot).toMatchObject({ phase: 'REVEAL', me: { score: 900 } });
    const later = [show(0), actions.reset(), actions.snapshotReceived(playerSnapshot())];
    expect(run(...later).snapshot?.phase).toBe('LOBBY');
  });

  it('takes any snapshot of another game', () => {
    const other = playerSnapshot({ gameId: 'b'.repeat(24) });
    expect(player(show(2), actions.snapshotReceived(other)).snapshot.phase).toBe('LOBBY');
  });

  it('unlocks a refused answer and says why', () => {
    const state = player(show(0), actions.answerSent(['a']), actions.answerRefused('Too fast'));
    expect(state).toMatchObject({ pendingAnswer: null, answerError: 'Too fast' });
    expect(player(show(0), actions.answerSent(['a'])).answerError).toBeNull();
  });

  it('keeps an answer that is on its way when a snapshot does not have it yet', () => {
    const state = player(
      show(0),
      actions.answerSent(['a']),
      actions.snapshotReceived(playerSnapshot(asking())),
    );
    expect(state.pendingAnswer).toEqual(['a']);
  });

  it('keeps the host up to date', () => {
    const players = [{ id: 'p2', nickname: 'Bob', connected: false }];
    const lobby = { count: 1, locked: true, hostConnected: true, players };
    expect(host(actions.lobbyUpdated(lobby)).snapshot).toMatchObject({ locked: true, players });
    const progress = { qIndex: 0, answered: 3, total: 5 };
    const { snapshot } = host(show(0), actions.progressed(progress));
    expect(snapshot).toMatchObject({ answered: 3, expected: 5 });
    expect(host(show(1), actions.progressed(progress)).snapshot.answered).toBe(0);
    expect(player(actions.lobbyUpdated({ ...lobby, hostConnected: false })).snapshot).toMatchObject(
      { playerCount: 1, hostConnected: false },
    );
  });

  it('estimates the clock offset from a snapshot, until there are measurements', () => {
    const snapshot = playerSnapshot({ serverNow: Date.now() + 300_000 });
    expect(run(actions.snapshotReceived(snapshot)).offsetMs).toBeGreaterThan(299_000);
  });

  it('ignores events without a game', () => {
    expect(run(show(0), actions.resultReceived(result())).snapshot).toBeNull();
  });
});
