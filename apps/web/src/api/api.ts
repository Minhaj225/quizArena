import type { LoginBody, QuizDto, QuizSummaryDto, RegisterBody, UserDto } from '@quizarena/shared';
import type { ThunkAction, UnknownAction } from '@reduxjs/toolkit';
import { createApi } from '@reduxjs/toolkit/query/react';
import { baseQueryWithRefresh } from './baseQuery';

export const api = createApi({
  baseQuery: baseQueryWithRefresh((dispatch) => void dispatch(markLoggedOut())),
  tagTypes: ['Me', 'Quiz', 'Game'],
  endpoints: (build) => ({
    /** Null means logged out, which is an answer and not an error. */
    getMe: build.query<UserDto | null, void>({
      queryFn: async (_arg, _api, _extra, baseQuery) => {
        const { data, error } = await baseQuery({ url: '/auth/me' });
        if (error?.status === 401) return { data: null };
        return error ? { error } : { data: data as UserDto };
      },
      providesTags: ['Me'],
    }),
    register: build.mutation<UserDto, RegisterBody>({
      query: (body) => ({ url: '/auth/register', method: 'POST', body }),
    }),
    login: build.mutation<UserDto, LoginBody>({
      query: (body) => ({ url: '/auth/login', method: 'POST', body }),
    }),
    logout: build.mutation<null, void>({
      query: () => ({ url: '/auth/logout', method: 'POST' }),
    }),
    listQuizzes: build.query<QuizSummaryDto[], void>({
      query: () => ({ url: '/quizzes' }),
      providesTags: [{ type: 'Quiz', id: 'LIST' }],
    }),
    getQuiz: build.query<QuizDto, string>({
      query: (id) => ({ url: `/quizzes/${encodeURIComponent(id)}` }),
      providesTags: (_quiz, _error, id) => [{ type: 'Quiz', id }],
    }),
  }),
});

/**
 * RequireAuth watches getMe, so this sends the host to the login page. The explicit type breaks the
 * inference cycle between `api` and its base query.
 */
function markLoggedOut(): ThunkAction<void, unknown, unknown, UnknownAction> {
  return (dispatch) => {
    dispatch(api.util.updateQueryData('getMe', undefined, () => null) as never);
  };
}

export const {
  useGetMeQuery,
  useRegisterMutation,
  useLoginMutation,
  useLogoutMutation,
  useListQuizzesQuery,
  useGetQuizQuery,
} = api;
