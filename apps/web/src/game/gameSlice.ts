import {
  isNewer,
  type GamePosition,
  type HostSnapshot,
  type LobbyPlayer,
  type LobbyUpdate,
  type PlayerResult,
  type PlayerSnapshot,
  type PublicQuestion,
  type RankedPlayer,
  type Reveal,
} from '@quizarena/shared';
import { createSlice, isAnyOf, type PayloadAction, type UnknownAction } from '@reduxjs/toolkit';

export type GameNotice = 'KICKED' | 'REJOIN_FAILED' | 'NOT_FOUND';

export type GameState = {
  snapshot: PlayerSnapshot | HostSnapshot | null;
  /** Why there is no game any more. */
  notice: GameNotice | null;
  /** This player's answer while the server has not confirmed it. */
  pendingAnswer: string[] | null;
  answerError: string | null;
  /** Server clock minus this device's clock, roughly. Used until time:sync has measured it. */
  offsetMs: number;
  /** Events that arrived before the first snapshot. */
  early: UnknownAction[];
};

const initialState: GameState = {
  snapshot: null,
  notice: null,
  pendingAnswer: null,
  answerError: null,
  offsetMs: 0,
  early: [],
};

export const isPlayer = (snapshot: PlayerSnapshot | HostSnapshot): snapshot is PlayerSnapshot =>
  'me' in snapshot;

/**
 * Messages can be repeated, and a snapshot can be older than the events that overtook it. So
 * everything that is behind the current position is ignored.
 */
const gameSlice = createSlice({
  name: 'game',
  initialState,
  reducers: {
    snapshotReceived: {
      prepare: (snapshot: PlayerSnapshot | HostSnapshot) => ({
        payload: snapshot,
        meta: { receivedAt: Date.now() },
      }),
      reducer(
        state,
        action: PayloadAction<PlayerSnapshot | HostSnapshot, string, { receivedAt: number }>,
      ) {
        const next = action.payload;
        const current = state.snapshot;
        if (current && current.gameId === next.gameId && isNewer(current, next)) return;
        if (!current || isNewer(next, current) || current.gameId !== next.gameId) {
          state.pendingAnswer = null;
          state.answerError = null;
        }
        // A snapshot that was on its way while the answer was confirmed does not know about it.
        const samePosition = current && !isNewer(next, current) && current.gameId === next.gameId;
        const known = samePosition && isPlayer(current) ? current.me.answer : null;
        state.snapshot = next;
        if (isPlayer(state.snapshot)) state.snapshot.me.answer ??= known;
        state.notice = null;
        state.offsetMs = next.serverNow - action.meta.receivedAt;
      },
    },
    lobbyUpdated(state, action: PayloadAction<LobbyUpdate & { players?: LobbyPlayer[] }>) {
      const { snapshot } = state;
      if (!snapshot) return;
      const { count, locked, hostConnected, players } = action.payload;
      Object.assign(snapshot, { playerCount: count, locked, hostConnected });
      if (players && !isPlayer(snapshot)) snapshot.players = players;
    },
    questionShown(state, { payload: question }: PayloadAction<PublicQuestion>) {
      const { snapshot } = state;
      const position: GamePosition = { phase: 'QUESTION', qIndex: question.qIndex };
      if (!snapshot || !isNewer(position, snapshot)) return;
      Object.assign(snapshot, position, { question, reveal: null });
      state.pendingAnswer = null;
      state.answerError = null;
      if (isPlayer(snapshot)) Object.assign(snapshot.me, { answer: null, result: null });
      else Object.assign(snapshot, { answered: 0, expected: snapshot.playerCount });
      // Whoever joined during the previous question may answer from this one on.
      if (isPlayer(snapshot)) snapshot.me.canAnswer = true;
    },
    progressed(
      state,
      { payload }: PayloadAction<{ qIndex: number; answered: number; total: number }>,
    ) {
      const { snapshot } = state;
      if (!snapshot || isPlayer(snapshot) || snapshot.qIndex !== payload.qIndex) return;
      snapshot.answered = payload.answered;
      snapshot.expected = payload.total;
    },
    questionRevealed(state, { payload: reveal }: PayloadAction<Reveal>) {
      const { snapshot } = state;
      const position: GamePosition = { phase: 'REVEAL', qIndex: reveal.qIndex };
      if (!snapshot || !isNewer(position, snapshot)) return;
      if (snapshot.question?.qIndex !== reveal.qIndex) snapshot.question = null;
      Object.assign(snapshot, position, { reveal });
      state.answerError = null;
    },
    leaderboardUpdated(
      state,
      { payload }: PayloadAction<{ qIndex: number; top: RankedPlayer[]; revealAt: number }>,
    ) {
      if (state.snapshot?.qIndex === payload.qIndex) state.snapshot.top = payload.top;
    },
    resultReceived(state, { payload: result }: PayloadAction<PlayerResult>) {
      const { snapshot } = state;
      if (!snapshot || !isPlayer(snapshot) || snapshot.qIndex !== result.qIndex) return;
      const { totalScore: score, rank, streak } = result;
      Object.assign(snapshot.me, { result, score, rank, streak });
    },
    gameEnded(state, { payload }: PayloadAction<{ gameId: string; podium: RankedPlayer[] }>) {
      const { snapshot } = state;
      if (snapshot?.gameId !== payload.gameId) return;
      Object.assign(snapshot, {
        phase: 'ENDED',
        podium: payload.podium,
        question: null,
        reveal: null,
      });
    },
    answerSent(state, action: PayloadAction<string[]>) {
      state.pendingAnswer = action.payload;
      state.answerError = null;
    },
    answerAccepted(state) {
      const { snapshot, pendingAnswer } = state;
      if (snapshot && isPlayer(snapshot)) snapshot.me.answer ??= pendingAnswer;
      state.pendingAnswer = null;
    },
    answerRefused(state, action: PayloadAction<string>) {
      state.pendingAnswer = null;
      state.answerError = action.payload;
    },
    /** The game is over for this tab. */
    dismissed(_state, action: PayloadAction<GameNotice>) {
      return { ...initialState, notice: action.payload };
    },
    reset: () => initialState,
  },
});

export const gameActions = gameSlice.actions;

const isProgress = isAnyOf(
  gameActions.questionShown,
  gameActions.questionRevealed,
  gameActions.leaderboardUpdated,
  gameActions.resultReceived,
  gameActions.gameEnded,
);
const MAX_EARLY = 20;

/** Keeps what overtakes the first snapshot, and applies it afterwards. */
export function gameReducer(state: GameState | undefined, action: UnknownAction): GameState {
  if (state && !state.snapshot && isProgress(action)) {
    return { ...state, early: [...state.early, action].slice(-MAX_EARLY) };
  }
  const next = gameSlice.reducer(state, action);
  if (!next.snapshot || next.early.length === 0) return next;
  return next.early.reduce(gameSlice.reducer, { ...next, early: [] });
}
