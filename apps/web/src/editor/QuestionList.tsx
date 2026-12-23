import { QUIZ_LIMITS, type Question, type QuestionType } from '@quizarena/shared';
import type { Dispatch } from 'react';
import { Button } from '../components/Button';
import type { EditorAction } from './editorReducer';

export const TYPE_NAMES: Record<QuestionType, string> = {
  single: 'Single answer',
  multi: 'Multiple answers',
  tf: 'True or false',
};
const TYPES = Object.keys(TYPE_NAMES) as QuestionType[];

export function QuestionList({
  questions,
  selectedId,
  dispatch,
}: {
  questions: Question[];
  selectedId: string | null;
  dispatch: Dispatch<EditorAction>;
}) {
  const full = questions.length >= QUIZ_LIMITS.questions;
  return (
    <div className="grid grid-cols-1 content-start gap-4">
      {questions.length > 0 && (
        <ol
          aria-label="Questions"
          className="grid grid-cols-1 gap-1 lg:max-h-[60dvh] lg:overflow-y-auto"
        >
          {questions.map(({ id, text }, index) => {
            const number = index + 1;
            const title = text.trim() || 'No text yet';
            const selected = id === selectedId;
            return (
              <li
                key={id}
                className={`flex items-center rounded-lg border ${
                  selected ? 'border-ink bg-white' : 'border-transparent hover:bg-white'
                }`}
              >
                <button
                  type="button"
                  aria-label={`Question ${number}: ${title}`}
                  aria-current={selected || undefined}
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-3 px-3 text-left"
                  onClick={() => dispatch({ type: 'selected', id })}
                >
                  <span className="font-bold tabular-nums">{number}</span>
                  <span className={`truncate ${text.trim() ? '' : 'text-ink-soft'}`}>{title}</span>
                </button>
                {([-1, 1] as const).map((by) => (
                  <button
                    key={by}
                    type="button"
                    aria-label={`Move question ${number} ${by < 0 ? 'up' : 'down'}`}
                    disabled={by < 0 ? index === 0 : number === questions.length}
                    className="grid size-11 place-items-center disabled:opacity-25"
                    onClick={() => dispatch({ type: 'questionMoved', id, by })}
                  >
                    <svg viewBox="0 0 12 8" className="w-3" aria-hidden="true">
                      <path
                        d={by < 0 ? 'M1 7l5-5 5 5' : 'M1 1l5 5 5-5'}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                      />
                    </svg>
                  </button>
                ))}
              </li>
            );
          })}
        </ol>
      )}
      <div className="grid gap-2">
        <h2 className="font-semibold">
          {full ? `A quiz can have ${QUIZ_LIMITS.questions} questions` : 'Add a question'}
        </h2>
        <div className="flex flex-wrap gap-2">
          {TYPES.map((questionType) => (
            <Button
              key={questionType}
              tone="secondary"
              disabled={full}
              onClick={() => dispatch({ type: 'questionAdded', questionType })}
            >
              {TYPE_NAMES[questionType]}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}
