import { publishProblems, type QuizDto } from '@quizarena/shared';
import { useEffect, useEffectEvent, useReducer, useRef, useState } from 'react';
import { useParams } from 'react-router';
import {
  useGetMeQuery,
  useGetQuizQuery,
  usePublishQuizMutation,
  useUpdateQuizMutation,
} from '../api/api';
import { errorMessage } from '../api/baseQuery';
import { Button } from '../components/Button';
import { PageSkeleton } from '../components/RequireAuth';
import { clearDraft, draftKey, loadDraft, storeDraft } from '../editor/draftStore';
import { editorReducer, initEditor, type Draft } from '../editor/editorReducer';
import { PublishBar } from '../editor/PublishBar';
import { QuestionEditorCard } from '../editor/QuestionEditorCard';
import { QuestionList } from '../editor/QuestionList';
import { QuizMetaForm } from '../editor/QuizMetaForm';
import { enqueueSave, registerEditor } from '../editor/saveQueue';
import { useAutosave } from '../editor/useAutosave';
import { NotFoundPage } from './NotFoundPage';
import { useHostQuiz } from './useHostQuiz';

export function EditorPage() {
  const { id = '' } = useParams();
  const { data: user } = useGetMeQuery();
  const { currentData: quiz, error, isFetching, refetch } = useGetQuizQuery(id);

  // The key gives every quiz its own editor state, read once from the loaded quiz.
  if (quiz && user) {
    const storageKey = draftKey(user.id, quiz.id);
    return <Editor key={storageKey} quiz={quiz} storageKey={storageKey} />;
  }
  if (error && 'status' in error && error.status === 404) {
    return <NotFoundPage what="Quiz" to="/dashboard" label="Go to your quizzes" />;
  }
  if (error) {
    return (
      <main className="mx-auto grid max-w-md justify-items-start gap-4 p-4 pt-8">
        <p role="alert">{errorMessage(error)}</p>
        <Button disabled={isFetching} onClick={() => void refetch()}>
          Try again
        </Button>
      </main>
    );
  }
  return <PageSkeleton />;
}

const DEMOTED = 'Moved back to draft: finish the questions, then publish again.';

function Editor({ quiz, storageKey }: { quiz: QuizDto; storageKey: string }) {
  const [{ draft, selectedId, revision }, dispatch] = useReducer(editorReducer, quiz, (loaded) =>
    initEditor(loaded, loadDraft(storageKey)),
  );
  const [updateQuiz] = useUpdateQuizMutation();
  const [publishQuiz] = usePublishQuizMutation();
  const [publishing, setPublishing] = useState(false);
  const [checked, setChecked] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const { hostQuiz, hosting, error: hostError } = useHostQuiz();
  // As of the latest save. `quiz` is only up to date after the next render.
  const savedStatus = useRef(quiz.status);

  async function save(body: Draft) {
    const wasPublished = quiz.status === 'published';
    const { status } = await enqueueSave(quiz.id, () => updateQuiz({ id: quiz.id, body }).unwrap());
    clearDraft(storageKey, body);
    savedStatus.current = status;
    if (wasPublished && status === 'draft') setMessage(DEMOTED);
  }
  const { status: saveStatus, flush } = useAutosave({ draft, revision, save });

  useEffect(() => {
    if (revision > 0) storeDraft(storageKey, draft);
  }, [revision, draft, storageKey]);
  useEffect(() => registerEditor(flush), [flush]);

  async function publish() {
    setMessage(null);
    const incomplete = publishProblems(draft).length > 0;
    setChecked(incomplete);
    if (incomplete) return;
    setPublishing(true);
    try {
      if (await flush()) savedStatus.current = (await publishQuiz(quiz.id).unwrap()).status;
      else setMessage('Not published, because the latest changes could not be saved.');
    } catch (err) {
      setMessage(errorMessage(err));
    } finally {
      setPublishing(false);
    }
  }

  async function readyToHost() {
    setMessage(null);
    if (!(await flush())) {
      setMessage('Not started, because the latest changes could not be saved.');
      return false;
    }
    if (savedStatus.current === 'published') return true;
    setMessage(DEMOTED);
    return false;
  }

  const handleKey = useEffectEvent((event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void flush();
      return;
    }
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key] as -1 | 1 | undefined;
    // On a select, Alt+Down opens the list.
    if (!by || !event.altKey || !selectedId || event.target instanceof HTMLSelectElement) return;
    event.preventDefault();
    dispatch({ type: 'questionMoved', id: selectedId, by });
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKey(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const selected = draft.questions.find((question) => question.id === selectedId);
  return (
    <main className="mx-auto grid max-w-6xl grid-cols-1 gap-8 p-4 pt-6">
      <h1 className="sr-only">Edit quiz</h1>
      <PublishBar
        status={quiz.status}
        saveStatus={saveStatus}
        publishing={publishing}
        // Worked out again on every edit, so solved problems disappear from the list.
        problems={checked ? publishProblems(draft) : []}
        hosting={hosting}
        message={message ?? hostError}
        onSave={() => void flush()}
        onPublish={() => void publish()}
        onHost={() => void hostQuiz(quiz.id, readyToHost)}
        onSelectQuestion={(id) => dispatch({ type: 'selected', id })}
      />
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <div className="grid grid-cols-1 content-start gap-6">
          <QuizMetaForm
            value={draft}
            onChange={(patch) => dispatch({ type: 'metaChanged', patch })}
          />
          <QuestionList questions={draft.questions} selectedId={selectedId} dispatch={dispatch} />
        </div>
        {selected ? (
          <QuestionEditorCard key={selected.id} question={selected} dispatch={dispatch} />
        ) : (
          <p className="text-lg text-ink-soft">
            Add a question to start. Alt+↑ and Alt+↓ move the selected question, Ctrl+S saves.
          </p>
        )}
      </div>
    </main>
  );
}
