import { useId, type ComponentProps } from 'react';

export const inputClass =
  'min-h-11 w-full rounded-lg border border-line bg-white px-3 aria-invalid:border-answer-1';

export function Field({
  label,
  error,
  ...props
}: ComponentProps<'input'> & { label: string; error?: string | undefined }) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      <input
        id={id}
        className={inputClass}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        {...props}
      />
      {error && (
        <p id={errorId} className="text-sm text-answer-1">
          {error}
        </p>
      )}
    </div>
  );
}
