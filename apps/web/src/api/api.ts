import type {
  CreatedGame,
  CreateQuizBody,
  GameResultsResponse,
  GameSummaryDto,
  LoginBody,
  QuizDto,
  QuizSummaryDto,
  RegisterBody,
  RoomInfo,
  UpdateQuizBody,
  UserDto,
} from '@quizarena/shared';
import type { ThunkAction, UnknownAction } from '@reduxjs/toolkit';
import { createApi } from '@reduxjs/toolkit/query/react';
import { saveFile } from '../results/downloadCsv';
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
      onQueryStarted: async ({ id, body }, { dispatch, queryFulfilled }) => {
        const { data } = (await queryFulfilled.catch(() => null)) ?? {};
        if (!data) return;
        const saved = { ...body, status: data.status, updatedAt: data.updatedAt };
        dispatch(
          api.util.updateQueryData('getQuiz', id, (quiz) => void Object.assign(quiz, saved)),
        );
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
    createGame: build.mutation<CreatedGame, string>({
      query: (quizId) => ({ url: '/games', method: 'POST', body: { quizId } }),
    }),
    listGames: build.query<GameSummaryDto[], void>({
      query: () => ({ url: '/games' }),
      providesTags: ['Game'],
    }),
    getResults: build.query<GameResultsResponse, string>({
      query: (id) => ({ url: `/games/${encodeURIComponent(id)}` }),
      providesTags: ['Game'],
    }),
    /**
     * Fetched by the page and not opened as a link: browsers keep the login apart for a site and an
     * API on unrelated domains, and a link could not renew an expired login. The file is saved here,
     * so that it does not end up in the store.
     */
    downloadResults: build.mutation<null, { id: string; fileName: string }>({
      queryFn: async ({ id, fileName }, _api, _extra, baseQuery) => {
        const { data, error } = await baseQuery({
          url: `/games/${id}/results.csv`,
          responseHandler: (response) => (response.ok ? response.blob() : response.json()),
        });
        if (error) return { error };
        saveFile(data as Blob, fileName);
        return { data: null };
      },
    }),
    sendReport: build.mutation<null, string>({
      query: (id) => ({ url: `/games/${id}/email-report`, method: 'POST' }),
    }),
    getRoom: build.query<RoomInfo, string>({
      query: (code) => ({ url: `/rooms/${encodeURIComponent(code)}` }),
      // A room can be locked or closed at any moment.
      keepUnusedDataFor: 0,
    }),
    publishQuiz: build.mutation<QuizDto, string>({
      query: (id) => ({ url: `/quizzes/${id}/publish`, method: 'POST' }),
      invalidatesTags: (quiz) => (quiz ? [QUIZ_LIST] : []),
      // Not by loading the quiz again: that reply could be older than an edit saved meanwhile.
      onQueryStarted: async (id, { dispatch, queryFulfilled }) => {
        const { data } = (await queryFulfilled.catch(() => null)) ?? {};
        if (!data) return;
        const { status, updatedAt } = data;
        dispatch(
          api.util.updateQueryData(
            'getQuiz',
            id,
            (quiz) => void Object.assign(quiz, { status, updatedAt }),
          ),
        );
      },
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
  useCreateGameMutation,
  useGetRoomQuery,
  useListGamesQuery,
  useGetResultsQuery,
  useDownloadResultsMutation,
  useSendReportMutation,
} = api;
