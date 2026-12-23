import type { Ack, HostRole, HostSnapshot, PlayerSnapshot } from '@quizarena/shared';
import type { ThunkAction, UnknownAction } from '@reduxjs/toolkit';
import type { Sockets } from '../socket/sockets';
import { connectionActions } from '../store/connectionSlice';
import { gameActions, type GameState } from './gameSlice';
import { clearSeat, endJoinAttempt, joinAttempt, loadSeat, saveSeat, type Seat } from './seatStore';

type Thunk<R> = ThunkAction<R, { game: GameState }, Sockets, UnknownAction>;
export type Outcome = Ack<Record<never, never>>;

/** Keeps the player in the game over reconnects, until they are kicked or the game is gone. */
function keepSeat(code: string, seat: Seat): Thunk<void> {
  return (dispatch, _getState, sockets) => {
    const giveUp = (notice: 'KICKED' | 'REJOIN_FAILED') => {
      sockets.setSession(null);
      clearSeat(code);
      dispatch(gameActions.dismissed(notice));
    };
    const { playerId, rejoinToken } = seat;
    sockets.setSession({
      async restore(send) {
        const ack = (await send('player:rejoin', { code, playerId, rejoinToken })) as Ack<{
          snapshot: PlayerSnapshot;
        }>;
        if (ack.ok) dispatch(gameActions.snapshotReceived(ack.data.snapshot));
        else if (ack.code === 'KICKED') giveUp('KICKED');
        else if (ack.code === 'NOT_FOUND') giveUp('REJOIN_FAILED');
        else throw new Error(ack.message);
      },
      onKicked: () => giveUp('KICKED'),
    });
  };
}

export const joinGame =
  ({ code, nickname }: { code: string; nickname: string }): Thunk<Promise<Outcome>> =>
  async (dispatch, _getState, sockets) => {
    sockets.setSession(null);
    dispatch(gameActions.reset());
    dispatch(connectionActions.connectRequested('play'));
    const clientMsgId = joinAttempt(code, nickname);
    const ack = (await sockets.request('player:join', { code, nickname, clientMsgId })) as Ack<
      Seat & { snapshot: PlayerSnapshot }
    >;
    // INTERNAL says nothing about whether the join went through.
    if (ack.ok || ack.code !== 'INTERNAL') endJoinAttempt();
    if (!ack.ok) return ack;
    const { snapshot, gameId, playerId, rejoinToken } = ack.data;
    const seat = { gameId, playerId, rejoinToken };
    saveSeat(code, seat);
    dispatch(keepSeat(code, seat));
    dispatch(gameActions.snapshotReceived(snapshot));
    return { ok: true, data: {} };
  };

/** Takes the saved seat for this code. False when there is none. */
export const rejoinGame =
  (code: string): Thunk<boolean> =>
  (dispatch) => {
    const seat = loadSeat(code);
    if (!seat) return false;
    dispatch(keepSeat(code, seat));
    dispatch(connectionActions.connectRequested('play'));
    return true;
  };

export const submitAnswer =
  (optionIds: string[]): Thunk<Promise<void>> =>
  async (dispatch, getState, sockets) => {
    const { snapshot, pendingAnswer } = getState().game;
    if (snapshot?.phase !== 'QUESTION' || pendingAnswer) return;
    const { gameId, qIndex } = snapshot;
    dispatch(gameActions.answerSent(optionIds));
    const clientMsgId = crypto.randomUUID();
    const ack = (await sockets.request('answer:submit', {
      gameId,
      qIndex,
      optionIds,
      clientMsgId,
    })) as Ack<{ duplicate?: true }>;
    // An earlier answer counted, and perhaps not this one. The snapshot tells which.
    if (ack.ok && ack.data.duplicate) await sockets.refresh();
    // The reply may come so late that it is about an earlier question.
    if (getState().game.snapshot?.qIndex !== qIndex) return;
    dispatch(ack.ok ? gameActions.answerAccepted() : gameActions.answerRefused(ack.message));
  };

/** Closes the connection. A player's seat stays saved for coming back. */
export const leaveGame = (): Thunk<void> => (dispatch, _getState, sockets) => {
  sockets.setSession(null);
  dispatch(connectionActions.disconnectRequested());
  dispatch(gameActions.reset());
};

export const attachHost =
  ({ gameId, role }: { gameId: string; role: HostRole }): Thunk<void> =>
  (dispatch, _getState, sockets) => {
    dispatch(gameActions.reset());
    sockets.setSession({
      async restore(send) {
        const ack = (await send('host:attach', { gameId, role })) as Ack<{
          snapshot: HostSnapshot;
        }>;
        if (ack.ok) {
          dispatch(gameActions.snapshotReceived(ack.data.snapshot));
        } else if (ack.code === 'NOT_FOUND' || ack.code === 'BAD_REQUEST') {
          sockets.setSession(null);
          dispatch(gameActions.dismissed('NOT_FOUND'));
        } else {
          throw new Error(ack.message);
        }
      },
    });
    dispatch(connectionActions.connectRequested('host'));
  };

/** A command about the game this host is attached to. Its effect arrives as an event. */
const command =
  (event: string, extra: object = {}): Thunk<Promise<Outcome>> =>
  async (_dispatch, getState, sockets) => {
    const gameId = getState().game.snapshot?.gameId;
    return (await sockets.request(event, { gameId, ...extra })) as Outcome;
  };
/** Names the question on the screen, so that a second click cannot skip the following one. */
const questionCommand =
  (event: string): Thunk<Promise<Outcome>> =>
  (dispatch, getState) =>
    dispatch(command(event, { qIndex: getState().game.snapshot?.qIndex }));

export const setLocked = (locked: boolean) => command('lobby:lock', { locked });
export const kickPlayer = (playerId: string) => command('player:kick', { playerId });
export const startGame = () => command('game:start');
export const endGame = () => command('game:end');
export const closeQuestion = () => questionCommand('question:close');
export const nextQuestion = () => questionCommand('question:next');
