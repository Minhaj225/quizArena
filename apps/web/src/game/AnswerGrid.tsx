import type { PublicQuestion } from '@quizarena/shared';
import { useState } from 'react';
import { ANSWER_COLORS, AnswerShape } from '../components/AnswerShape';
import { Button } from '../components/Button';

/** The answers as large buttons that fill the space they get. */
export function AnswerGrid(props: {
  question: PublicQuestion;
  /** The answer that was given, if any. */
  answer: string[] | null;
  disabled: boolean;
  onAnswer: (optionIds: string[]) => void;
}) {
  const { question, answer, disabled, onAnswer } = props;
  const [chosen, setChosen] = useState<string[]>([]);
  const several = question.type === 'multi';
  const locked = disabled || answer !== null;
  const selected = answer ?? chosen;

  function handleTap(id: string) {
    if (!several) onAnswer([id]);
    else setChosen((ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]));
  }

  const { options } = question;
  return (
    <div className="flex flex-1 flex-col gap-2">
      <div
        className={`grid flex-1 auto-rows-fr gap-2 ${options.length > 2 ? 'grid-cols-2' : 'grid-cols-1'}`}
      >
        {options.map(({ id, text }, index) => {
          const on = selected.includes(id);
          return (
            <button
              key={id}
              type="button"
              aria-pressed={on}
              disabled={locked}
              onClick={() => handleTap(id)}
              className={`flex min-h-28 touch-manipulation flex-col items-center justify-center gap-3 rounded-lg p-3 text-lg leading-snug font-bold text-white wrap-anywhere ${
                ANSWER_COLORS[index]
              } ${on ? 'ring-4 ring-ink ring-inset' : locked ? 'opacity-40' : ''} ${
                options.length === 3 && index === 2 ? 'col-span-2' : ''
              }`}
            >
              <AnswerShape index={index} className="size-10 shrink-0" />
              {text}
            </button>
          );
        })}
      </div>
      {several && answer === null && (
        <Button
          disabled={locked || chosen.length === 0}
          // In reach even when a long question makes the page scroll.
          className="sticky bottom-2 min-h-14 text-lg disabled:bg-ink-soft disabled:opacity-100"
          onClick={() => onAnswer(chosen)}
        >
          Send answer
        </Button>
      )}
    </div>
  );
}
