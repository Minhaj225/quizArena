import {
  POINTS,
  QUIZ_LIMITS,
  TIME_LIMITS_SEC,
  type Question,
  type QuestionType,
} from '@quizarena/shared';
import { useId, type Dispatch, type ReactNode } from 'react';
import { ANSWER_COLORS, AnswerShape } from '../components/AnswerShape';
import { Button } from '../components/Button';
import { inputClass } from '../components/Field';
import type { EditorAction } from './editorReducer';
import { TYPE_NAMES } from './QuestionList';

export function QuestionEditorCard({
  question,
  dispatch,
}: {
  question: Question;
  dispatch: Dispatch<EditorAction>;
}) {
  const { id, type, text, options, correctOptionIds, timeLimitSec, points } = question;
  const textId = useId();
  const change = (patch: Partial<Pick<Question, 'text' | 'timeLimitSec' | 'points'>>) =>
    dispatch({ type: 'questionChanged', id, patch });
  // A quiz saved through the API can have a limit the list does not offer.
  const limits = [...new Set([...TIME_LIMITS_SEC, timeLimitSec])].sort((a, b) => a - b);

  function handleDelete() {
    if (!text.trim() || window.confirm(`Delete the question "${text}"?`)) {
      dispatch({ type: 'questionDeleted', id });
    }
  }

  return (
    <div className="grid grid-cols-1 content-start gap-6">
      <div className="grid gap-1.5">
        <label htmlFor={textId} className="font-semibold">
          Question
        </label>
        <textarea
          id={textId}
          rows={2}
          className={`${inputClass} py-2 text-xl font-semibold`}
          maxLength={QUIZ_LIMITS.questionText}
          value={text}
          onChange={(event) => change({ text: event.target.value })}
        />
      </div>

      <fieldset className="grid min-w-0 grid-cols-1 gap-2">
        <legend className="mb-2 font-semibold">
          {type === 'multi' ? 'Options: mark every correct one' : 'Options: mark the correct one'}
        </legend>
        {options.map((option, index) => {
          const name = type === 'tf' ? option.text : `Option ${index + 1}`;
          return (
            <div key={option.id} className={`flex items-center text-white ${ANSWER_COLORS[index]}`}>
              <AnswerShape index={index} className="mx-3 w-5 shrink-0" />
              {type === 'tf' ? (
                <span className="flex-1 py-3 font-semibold">{option.text}</span>
              ) : (
                <input
                  aria-label={name}
                  className="min-h-12 min-w-0 flex-1 bg-white px-3 text-ink"
                  maxLength={QUIZ_LIMITS.optionText}
                  value={option.text}
                  onChange={(event) =>
                    dispatch({
                      type: 'optionChanged',
                      id,
                      optionId: option.id,
                      text: event.target.value,
                    })
                  }
                />
              )}
              <label className="flex min-h-12 cursor-pointer items-center gap-2 px-3 font-semibold">
                <input
                  type={type === 'multi' ? 'checkbox' : 'radio'}
                  name={`correct-${id}`}
                  aria-label={`${name} is correct`}
                  className="size-5 accent-ink"
                  checked={correctOptionIds.includes(option.id)}
                  onChange={() => dispatch({ type: 'correctToggled', id, optionId: option.id })}
                />
                Correct
              </label>
              {type !== 'tf' && (
                <button
                  type="button"
                  aria-label={`Delete option ${index + 1}`}
                  disabled={options.length <= QUIZ_LIMITS.minOptions}
                  className="grid size-12 shrink-0 place-items-center disabled:opacity-30"
                  onClick={() => dispatch({ type: 'optionDeleted', id, optionId: option.id })}
                >
                  <svg viewBox="0 0 12 12" className="w-3" aria-hidden="true">
                    <path d="M1 1l10 10M11 1 1 11" stroke="currentColor" strokeWidth="2" />
                  </svg>
                </button>
              )}
            </div>
          );
        })}
        {type !== 'tf' && options.length < QUIZ_LIMITS.maxOptions && (
          <Button
            tone="secondary"
            className="justify-self-start"
            onClick={() => dispatch({ type: 'optionAdded', id })}
          >
            Add option
          </Button>
        )}
      </fieldset>

      <div className="flex flex-wrap gap-4">
        <Select
          label="Type"
          value={type}
          onChange={(value) =>
            dispatch({ type: 'typeChanged', id, questionType: value as QuestionType })
          }
        >
          {Object.entries(TYPE_NAMES).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </Select>
        <Select
          label="Time limit"
          value={timeLimitSec}
          onChange={(value) => change({ timeLimitSec: Number(value) })}
        >
          {limits.map((seconds) => (
            <option key={seconds} value={seconds}>
              {seconds} seconds
            </option>
          ))}
        </Select>
        <Select
          label="Points"
          value={points}
          onChange={(value) => change({ points: Number(value) as Question['points'] })}
        >
          {POINTS.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </Select>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button tone="secondary" onClick={() => dispatch({ type: 'questionDuplicated', id })}>
          Duplicate question
        </Button>
        <Button tone="danger" onClick={handleDelete}>
          Delete question
        </Button>
      </div>
    </div>
  );
}

function Select(props: {
  label: string;
  value: string | number;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="grid gap-1.5 font-semibold">
      {props.label}
      <select
        className={`${inputClass} font-normal`}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      >
        {props.children}
      </select>
    </label>
  );
}
