import type {
  CreateQuizBody,
  LoginBody,
  QuizDto,
  QuizSummaryDto,
  RegisterBody,
  UpdateQuizBody,
  UserDto,
} from '@quizarena/shared';
import type { ThunkAction, UnknownAction } from '@reduxjs/toolkit';
import { createApi } from '@reduxjs/toolkit/query/react';
import { baseQueryWithRefresh } from './baseQuery';

const QUIZ_LIST = { type: 'Quiz', id: 'LIST' } as const;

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
      providesTags: [QUIZ_LIST],
    }),
    getQuiz: build.query<QuizDto, string>({
      query: (id) => ({ url: `/quizzes/${encodeURIComponent(id)}` }),
      providesTags: (_quiz, _error, id) => [{ type: 'Quiz', id }],
    }),
    createQuiz: build.mutation<QuizDto, CreateQuizBody>({
      query: (body) => ({ url: '/quizzes', method: 'POST', body }),
      invalidatesTags: [QUIZ_LIST],
    }),
    updateQuiz: build.mutation<QuizDto, { id: string; body: UpdateQuizBody }>({
      query: ({ id, body }) => ({ url: `/quizzes/${id}`, method: 'PATCH', body }),
      invalidatesTags: (quiz) => (quiz ? [QUIZ_LIST] : []),
      // The cache changes at once, so an editor reopened during the request shows the edit.
      onQueryStarted: async ({ id, body }, { dispatch, queryFulfilled }) => {
        const { updateQueryData } = api.util;
        const edit = dispatch(
          updateQueryData('getQuiz', id, (quiz) => void Object.assign(quiz, body)),
        );
        try {
          const { status, updatedAt } = (await queryFulfilled).data;
          // Not the content: a newer edit may be in the cache already.
          dispatch(
            updateQueryData(
              'getQuiz',
              id,
              (quiz) => void Object.assign(quiz, { status, updatedAt }),
            ),
          );
        } catch {
          edit.undo();
        }
      },
    }),
    deleteQuiz: build.mutation<null, string>({
      query: (id) => ({ url: `/quizzes/${id}`, method: 'DELETE' }),
      invalidatesTags: (_result, error, id) => (error ? [] : [QUIZ_LIST, { type: 'Quiz', id }]),
    }),
    duplicateQuiz: build.mutation<QuizDto, string>({
      query: (id) => ({ url: `/quizzes/${id}/duplicate`, method: 'POST' }),
      invalidatesTags: [QUIZ_LIST],
    }),
    publishQuiz: build.mutation<QuizDto, string>({
      query: (id) => ({ url: `/quizzes/${id}/publish`, method: 'POST' }),
      invalidatesTags: (quiz) => (quiz ? [QUIZ_LIST, { type: 'Quiz', id: quiz.id }] : []),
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
  useCreateQuizMutation,
  useUpdateQuizMutation,
  useDeleteQuizMutation,
  useDuplicateQuizMutation,
  usePublishQuizMutation,
} = api;
