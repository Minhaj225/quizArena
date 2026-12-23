import type { ReactNode, SubmitEvent } from 'react';
import { Link } from 'react-router';
import { Button } from './Button';

/** The frame shared by the login and registration forms. */
export function AuthPage(props: {
  title: string;
  action: string;
  busy: boolean;
  error: string | null;
  onSubmit: (data: Record<string, string>) => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    props.onSubmit(Object.fromEntries(data) as Record<string, string>);
  }
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-6 p-6">
      <Link to="/" className="text-lg font-extrabold">
        QuizArena
      </Link>
      <h1 className="text-3xl font-extrabold">{props.title}</h1>
      <form noValidate onSubmit={handleSubmit} className="grid gap-4">
        {props.children}
        {props.error && (
          <p role="alert" className="rounded-lg bg-answer-1/10 p-3 text-answer-1">
            {props.error}
          </p>
        )}
        <Button type="submit" disabled={props.busy}>
          {props.action}
        </Button>
      </form>
      <p className="text-ink-soft">{props.footer}</p>
    </main>
  );
}
