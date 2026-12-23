import type { ErrorCode, PublishProblem } from '@quizarena/shared';
import {
  fetchBaseQuery,
  type BaseQueryApi,
  type BaseQueryFn,
  type FetchArgs,
  type FetchBaseQueryError,
} from '@reduxjs/toolkit/query/react';
import { config } from '../config';

export type ApiBaseQuery = BaseQueryFn<FetchArgs, unknown, FetchBaseQueryError>;

const REFRESH: FetchArgs = { url: '/auth/refresh', method: 'POST' };
/** A 401 from these is the answer itself, not an expired access token. */
const NO_REFRESH = ['/auth/login', '/auth/register', '/auth/logout'];

const send = fetchBaseQuery({
  baseUrl: `${config.apiUrl}/api`,
  credentials: 'include',
  // Saves wait for each other, so one that never ends would block all later ones.
  timeout: 20_000,
});

/** Repeats a request once after refreshing an expired access token. */
export function baseQueryWithRefresh(
  onLoggedOut: (dispatch: BaseQueryApi['dispatch']) => void,
): ApiBaseQuery {
  let refreshing: Promise<FetchBaseQueryError | undefined> | undefined;

  return async (args, queryApi, extra) => {
    const result = await send(args, queryApi, extra);
    if (result.error?.status !== 401 || NO_REFRESH.includes(args.url)) return result;

    // Shared, so parallel requests do not each rotate the refresh token. It gets its own signal:
    // cancelling the request that happened to start it must not cancel it for the others.
    refreshing ??= Promise.resolve(
      send(REFRESH, { ...queryApi, signal: new AbortController().signal }, extra),
    )
      .then(({ error }) => error)
      .finally(() => (refreshing = undefined));
    const refreshError = await refreshing;

    if (!refreshError) return send(args, queryApi, extra);
    // Only a refusal ends the session. With the network or the server down it may still be valid.
    if (refreshError.status !== 401) return { error: refreshError };
    onLoggedOut(queryApi.dispatch);
    return result;
  };
}

type ErrorBody = {
  code?: ErrorCode;
  message?: string;
  field?: string;
  problems?: PublishProblem[];
};

/** The server's error body, or an empty object when there is none. */
export function errorBody(error: unknown): ErrorBody {
  if (typeof error !== 'object' || error === null || !('data' in error)) return {};
  return typeof error.data === 'object' && error.data !== null ? error.data : {};
}

export function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    if (error.status === 'FETCH_ERROR' || error.status === 'TIMEOUT_ERROR') {
      return "Can't reach the server. Check your connection.";
    }
  }
  return errorBody(error).message ?? 'Something went wrong. Try again.';
}
