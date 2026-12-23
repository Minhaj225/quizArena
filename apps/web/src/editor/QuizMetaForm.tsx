import { QUIZ_LIMITS } from '@quizarena/shared';
import { useId } from 'react';
import { Field, inputClass } from '../components/Field';

export type QuizMeta = { title: string; description: string };

export function QuizMetaForm({
  value,
  onChange,
  titleError,
}: {
  value: QuizMeta;
  onChange: (patch: Partial<QuizMeta>) => void;
  titleError?: string | undefined;
}) {
  const descriptionId = useId();
  return (
    <div className="grid gap-4">
      <Field
        label="Title"
        value={value.title}
        maxLength={QUIZ_LIMITS.title}
        error={titleError}
        onChange={(event) => onChange({ title: event.target.value })}
      />
      <div className="grid gap-1.5">
        <label htmlFor={descriptionId} className="font-semibold">
          Description (optional)
        </label>
        <textarea
          id={descriptionId}
          rows={2}
          className={`${inputClass} py-2`}
          value={value.description}
          maxLength={QUIZ_LIMITS.description}
          onChange={(event) => onChange({ description: event.target.value })}
        />
      </div>
    </div>
  );
}
