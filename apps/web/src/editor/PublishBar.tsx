import type { PublishProblem, QuizStatus } from '@quizarena/shared';
import { Button } from '../components/Button';
import { StatusTag } from '../components/StatusTag';
import type { SaveStatus } from './useAutosave';

const SAVE_TEXT: Record<SaveStatus, string> = {
  saved: 'Saved',
  dirty: 'Unsaved changes',
  saving: 'Saving…',
  error: "Couldn't save. Press Ctrl+S to try again.",
};

export function PublishBar(props: {
  status: QuizStatus;
  saveStatus: SaveStatus;
  publishing: boolean;
  hosting: boolean;
  problems: PublishProblem[];
  message: string | null;
  onSave: () => void;
  onPublish: () => void;
  onHost: () => void;
  onSelectQuestion: (id: string) => void;
}) {
  const { status, saveStatus, problems, message } = props;
  return (
    <section aria-label="Save and publish" className="grid gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <StatusTag status={status} />
        <span role="status" className={saveStatus === 'error' ? 'text-answer-1' : 'text-ink-soft'}>
          {SAVE_TEXT[saveStatus]}
        </span>
        <div className="ml-auto flex gap-2">
          <Button
            tone="secondary"
            disabled={saveStatus === 'saved' || saveStatus === 'saving'}
            onClick={props.onSave}
          >
            Save
          </Button>
          {status === 'draft' ? (
            <Button disabled={props.publishing} onClick={props.onPublish}>
              Publish
            </Button>
          ) : (
            <Button disabled={props.hosting} onClick={props.onHost}>
              Host
            </Button>
          )}
        </div>
      </div>
      {message && (
        <p role="alert" className="text-answer-1">
          {message}
        </p>
      )}
      {problems.length > 0 && (
        <div role="alert" className="grid gap-1 border-l-4 border-answer-1 bg-white p-4">
          <p className="font-semibold">Before you can publish:</p>
          <ul className="grid gap-1">
            {problems.map(({ questionId, message: text }) => (
              <li key={`${questionId}:${text}`}>
                {questionId === null ? (
                  text
                ) : (
                  <button
                    type="button"
                    className="text-left underline"
                    onClick={() => props.onSelectQuestion(questionId)}
                  >
                    {text}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
