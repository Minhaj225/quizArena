import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { bestOffset, type ClockSample } from '@quizarena/shared';

export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';

export type ConnectionState = {
  status: ConnectionStatus;
  instance: string | null;
  rttMs: number | null;
  offsetMs: number | null;
  lastError: string | null;
  samples: ClockSample[];
};

const MAX_SAMPLES = 5;

const initialState: ConnectionState = {
  status: 'idle',
  instance: null,
  rttMs: null,
  offsetMs: null,
  lastError: null,
  samples: [],
};

const connectionSlice = createSlice({
  name: 'connection',
  initialState,
  reducers: {
    connectRequested: {
      prepare: (namespace: 'play' | 'host') => ({ payload: namespace }),
      reducer(state) {
        if (state.status !== 'connected') state.status = 'connecting';
        state.lastError = null;
      },
    },
    disconnectRequested(state) {
      state.status = 'idle';
    },
    connected(state) {
      state.status = 'connected';
      state.lastError = null;
      // Old samples may come from another server or network, so start measuring again. The offset
      // stays until then, or a running countdown would jump.
      state.samples = [];
      state.instance = null;
      state.rttMs = null;
    },
    disconnected(state, action: PayloadAction<string>) {
      state.status = action.payload === 'io client disconnect' ? 'idle' : 'reconnecting';
    },
    reconnecting(state) {
      state.status = 'reconnecting';
    },
    syncSampled(state, action: PayloadAction<{ sample: ClockSample; instance: string }>) {
      state.samples = [...state.samples, action.payload.sample].slice(-MAX_SAMPLES);
      state.instance = action.payload.instance;
      const best = bestOffset(state.samples);
      state.rttMs = best?.rttMs ?? null;
      state.offsetMs = best?.offsetMs ?? null;
    },
    failed(state, action: PayloadAction<string>) {
      state.status = 'error';
      state.lastError = action.payload;
    },
  },
});

export const connectionActions = connectionSlice.actions;
export const connectionReducer = connectionSlice.reducer;
