import { configureStore } from '@reduxjs/toolkit';
import { useDispatch, useSelector } from 'react-redux';
import { config } from '../config';
import { createPlaySocket } from '../socket/client';
import { socketMiddleware } from '../socket/middleware';
import { connectionReducer } from './connectionSlice';

export const store = configureStore({
  reducer: { connection: connectionReducer },
  middleware: (getDefault) =>
    getDefault().concat(
      socketMiddleware(createPlaySocket, { url: config.socketUrl, syncEveryMs: 5000 }),
    ),
});

export type RootState = ReturnType<typeof store.getState>;
export const useAppSelector = useSelector.withTypes<RootState>();
export const useAppDispatch = useDispatch.withTypes<typeof store.dispatch>();
