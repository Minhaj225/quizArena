import { useId, useState, type SubmitEvent } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../components/Button';

/** Where players type the code from the big screen. */
export function CodeForm() {
  const navigate = useNavigate();
  const id = useId();
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    // People copy the gap that the big screen shows in the middle.
    const code = (new FormData(event.currentTarget).get('code') as string).replace(/\D/g, '');
    if (code.length === 6) void navigate(`/play/${code}`);
    else setError('A game code has 6 digits');
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="grid max-w-md gap-1.5">
      <label htmlFor={id} className="font-semibold">
        Game code
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          name="code"
          inputMode="numeric"
          autoComplete="off"
          placeholder="123 456"
          maxLength={12}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          className="min-h-16 w-full min-w-0 rounded-lg border-2 border-ink bg-white px-4 text-3xl font-extrabold tracking-wider tabular-nums placeholder:text-line aria-invalid:border-answer-1"
        />
        <Button type="submit" className="px-6 text-lg">
          Join
        </Button>
      </div>
      {error && (
        <p id={`${id}-error`} className="text-answer-1">
          {error}
        </p>
      )}
    </form>
  );
}
