import { CreateQuizSchema } from '@quizarena/shared';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useCreateQuizMutation } from '../api/api';
import { errorMessage } from '../api/baseQuery';
import { Button } from '../components/Button';
import { QuizMetaForm } from '../editor/QuizMetaForm';

export function NewQuizPage() {
  const navigate = useNavigate();
  const [createQuiz, { isLoading, error }] = useCreateQuizMutation();
  const [meta, setMeta] = useState({ title: '', description: '' });
  const [titleError, setTitleError] = useState<string>();
  // `isLoading` disables the button a moment too late to stop a fast double click.
  const submitted = useRef(false);

  // On submit and not in an effect: StrictMode runs effects twice and would create two quizzes.
  async function handleSubmit() {
    const input = CreateQuizSchema.safeParse(meta);
    setTitleError(input.success ? undefined : input.error.issues[0]?.message);
    if (!input.success || submitted.current) return;
    submitted.current = true;
    const { data: quiz } = await createQuiz(input.data);
    // Stays locked after a success, until the editor has replaced this page.
    if (!quiz) submitted.current = false;
    else await navigate(`/quizzes/${quiz.id}/edit`, { replace: true });
  }

  return (
    <main className="mx-auto grid max-w-xl gap-6 p-4 pt-8">
      <h1 className="text-3xl font-extrabold">New quiz</h1>
      <form
        noValidate
        className="grid gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSubmit();
        }}
      >
        <QuizMetaForm
          value={meta}
          titleError={titleError}
          onChange={(patch) => setMeta((current) => ({ ...current, ...patch }))}
        />
        {error && (
          <p role="alert" className="text-answer-1">
            {errorMessage(error)}
          </p>
        )}
        <Button type="submit" disabled={isLoading} className="justify-self-start">
          Create quiz
        </Button>
      </form>
    </main>
  );
}
