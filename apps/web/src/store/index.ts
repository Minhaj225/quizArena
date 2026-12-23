import { configureStore } from '@reduxjs/toolkit';
import { useDispatch, useSelector } from 'react-redux';
import { api } from '../api/api';
import { config } from '../config';
import { gameReducer } from '../game/gameSlice';
import { createSocket } from '../socket/client';
import { createSockets } from '../socket/sockets';
import { connectionReducer } from './connectionSlice';

export function createStore(deps: { createSocket?: typeof createSocket } = {}) {
  const sockets = createSockets(deps.createSocket ?? createSocket, {
    url: config.socketUrl,
    syncEveryMs: 5000,
    // Asking who is logged in renews an expired login on the way, and shows the login page if that
    // fails (see RequireAuth).
    renewLogin: async () => {
      const { data, isError } = await store.dispatch(
        api.endpoints.getMe.initiate(undefined, { forceRefetch: true, subscribe: false }),
      );
      // After a failure, `data` still holds the earlier answer.
      if (isError || data === undefined) return 'UNREACHABLE';
      return data ? 'RENEWED' : 'LOGGED_OUT';
    },
  });
  const store = configureStore({
    reducer: {
      connection: connectionReducer,
      game: gameReducer,
      [api.reducerPath]: api.reducer,
    },
    middleware: (getDefault) =>
      getDefault({ thunk: { extraArgument: sockets } }).concat(api.middleware, sockets.middleware),
  });
  return store;
}

export const store = createStore();

export type RootState = ReturnType<typeof store.getState>;
export const useAppSelector = useSelector.withTypes<RootState>();
export const useAppDispatch = useDispatch.withTypes<typeof store.dispatch>();
