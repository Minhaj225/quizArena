import { LoginSchema } from '@quizarena/shared';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useLoginMutation } from '../api/api';
import { errorMessage } from '../api/baseQuery';
import { AuthPage } from '../components/AuthPage';
import { Field } from '../components/Field';
import { useStartSession } from './useStartSession';

export function LoginPage() {
  const [login] = useLoginMutation();
  const startSession = useStartSession();
  const [params] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(data: Record<string, string>) {
    const input = LoginSchema.safeParse(data);
    if (!input.success) {
      setError(input.error.issues[0]?.message ?? null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await login(input.data).unwrap();
      setError(await startSession());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthPage
      title="Log in"
      action="Log in"
      busy={busy}
      error={error}
      onSubmit={(data) => void handleSubmit(data)}
      footer={
        <>
          New here?{' '}
          <Link to={`/register?${params}`} className="font-semibold text-ink underline">
            Create an account
          </Link>
        </>
      }
    >
      <Field label="Email" name="email" type="email" autoComplete="email" />
      <Field label="Password" name="password" type="password" autoComplete="current-password" />
    </AuthPage>
  );
}
