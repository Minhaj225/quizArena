import type { QuizSummaryDto } from '@quizarena/shared';
import { useRef } from 'react';
import { Link } from 'react-router';
import { useDeleteQuizMutation, useDuplicateQuizMutation, useListQuizzesQuery } from '../api/api';
import { errorMessage } from '../api/baseQuery';
import { Button, buttonClass } from '../components/Button';
import { LoadFailed } from '../components/LoadFailed';
import { StatusTag } from '../components/StatusTag';
import { forgetSaves } from '../editor/saveQueue';
import { formatDate } from '../game/format';
import { PastGames } from '../results/PastGames';
import { useHostQuiz } from './useHostQuiz';

export function DashboardPage() {
  const { data: quizzes, error, isFetching, refetch } = useListQuizzesQuery();
  return (
    <main className="mx-auto grid max-w-4xl gap-6 p-4 pt-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-3xl font-extrabold">Your quizzes</h1>
        {quizzes && quizzes.length > 0 && (
          <Link to="/quizzes/new" className={buttonClass()}>
            New quiz
          </Link>
        )}
      </div>
      {quizzes ? (
        <QuizList quizzes={quizzes} />
      ) : error ? (
        <LoadFailed error={error} disabled={isFetching} onRetry={() => void refetch()} />
      ) : (
        <div role="status" aria-label="Loading quizzes" className="grid gap-px">
          {[0, 1, 2].map((row) => (
            <div key={row} className="h-20 bg-line/40 motion-safe:animate-pulse" />
          ))}
        </div>
      )}
      <PastGames />
    </main>
  );
}

function QuizList({ quizzes }: { quizzes: QuizSummaryDto[] }) {
  const [deleteQuiz, deletion] = useDeleteQuizMutation();
  const [duplicateQuiz, duplication] = useDuplicateQuizMutation();
  const { hostQuiz, hosting, error: hostError } = useHostQuiz();
  const failure = deletion.error ?? duplication.error;
  const error = hostError ?? (failure ? errorMessage(failure) : null);

  async function handleDelete(id: string) {
    const { error: refused } = await deleteQuiz(id);
    if (!refused) forgetSaves(id);
  }

  // `isLoading` disables the button a moment too late to stop a fast double click.
  const duplicating = useRef(false);
  async function handleDuplicate(id: string) {
    if (duplicating.current) return;
    duplicating.current = true;
    await duplicateQuiz(id);
    duplicating.current = false;
  }

  if (quizzes.length === 0) {
    return (
      <div className="grid justify-items-start gap-4">
        <p className="text-lg text-ink-soft">
          A quiz needs a title and at least one question. You can publish it when it is ready to
          play.
        </p>
        <Link to="/quizzes/new" className={buttonClass()}>
          Create your first quiz
        </Link>
      </div>
    );
  }
  return (
    <>
      {error && (
        <p role="alert" className="text-answer-1">
          {error}
        </p>
      )}
      <ul className="divide-y divide-line border-y border-line">
        {quizzes.map(({ id, title, status, questionCount, updatedAt }) => {
          const name = title.trim() || 'Untitled quiz';
          return (
            <li key={id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-4">
              <div className="grid min-w-0 flex-1 basis-64 gap-1">
                <Link
                  to={`/quizzes/${id}/edit`}
                  className="justify-self-start text-lg font-bold wrap-anywhere hover:underline"
                >
                  {name}
                </Link>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-soft">
                  <StatusTag status={status} />
                  <span>{questionCount === 1 ? '1 question' : `${questionCount} questions`}</span>
                  <span>Edited {formatDate(updatedAt)}</span>
                </div>
              </div>
              {status === 'published' && (
                <Button
                  aria-label={`Host ${name}`}
                  disabled={hosting}
                  onClick={() => void hostQuiz(id)}
                >
                  Host
                </Button>
              )}
              <Button
                tone="secondary"
                aria-label={`Duplicate ${name}`}
                disabled={duplication.isLoading}
                onClick={() => void handleDuplicate(id)}
              >
                Duplicate
              </Button>
              <Button
                tone="danger"
                aria-label={`Delete ${name}`}
                disabled={deletion.isLoading}
                onClick={() => {
                  if (window.confirm(`Delete "${name}"? This cannot be undone.`))
                    void handleDelete(id);
                }}
              >
                Delete
              </Button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
