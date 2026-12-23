import { configureStore } from '@reduxjs/toolkit';
import { useDispatch, useSelector } from 'react-redux';
import { api } from '../api/api';
import { config } from '../config';
import { createPlaySocket } from '../socket/client';
import { socketMiddleware } from '../socket/middleware';
import { connectionReducer } from './connectionSlice';

export const createStore = () =>
  configureStore({
    reducer: { connection: connectionReducer, [api.reducerPath]: api.reducer },
    middleware: (getDefault) =>
      getDefault().concat(
        api.middleware,
        socketMiddleware(createPlaySocket, { url: config.socketUrl, syncEveryMs: 5000 }),
      ),
  });

export const store = createStore();

export type RootState = ReturnType<typeof store.getState>;
export const useAppSelector = useSelector.withTypes<RootState>();
export const useAppDispatch = useDispatch.withTypes<typeof store.dispatch>();
