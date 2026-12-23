import { RegisterSchema } from '@quizarena/shared';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useRegisterMutation } from '../api/api';
import { errorBody, errorMessage } from '../api/baseQuery';
import { AuthPage } from '../components/AuthPage';
import { Field } from '../components/Field';
import { useStartSession } from './useStartSession';

type Errors = { form?: string | null; fields?: Record<string, string> };

export function RegisterPage() {
  const [register] = useRegisterMutation();
  const startSession = useStartSession();
  const [params] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Errors>({});

  async function handleSubmit(data: Record<string, string>) {
    const input = RegisterSchema.safeParse(data);
    if (!input.success) {
      const fields: Record<string, string> = {};
      for (const { path, message } of input.error.issues) fields[path.join('.')] ??= message;
      setErrors({ fields });
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      await register(input.data).unwrap();
      setErrors({ form: await startSession() });
    } catch (err) {
      const { field } = errorBody(err);
      const message = errorMessage(err);
      setErrors(field ? { fields: { [field]: message } } : { form: message });
    } finally {
      setBusy(false);
    }
  }

  const field = (name: string) => ({ name, error: errors.fields?.[name] });
  return (
    <AuthPage
      title="Create an account"
      action="Create account"
      busy={busy}
      error={errors.form ?? null}
      onSubmit={(data) => void handleSubmit(data)}
      footer={
        <>
          Already have an account?{' '}
          <Link to={`/login?${params}`} className="font-semibold text-ink underline">
            Log in
          </Link>
        </>
      }
    >
      <Field label="Name" autoComplete="name" {...field('name')} />
      <Field label="Email" type="email" autoComplete="email" {...field('email')} />
      <Field label="Password" type="password" autoComplete="new-password" {...field('password')} />
    </AuthPage>
  );
}
