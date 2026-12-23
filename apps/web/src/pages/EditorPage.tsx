import { publishProblems, type QuizDto } from '@quizarena/shared';
import { useEffect, useEffectEvent, useReducer, useState } from 'react';
import { useParams } from 'react-router';
import { useGetQuizQuery, usePublishQuizMutation, useUpdateQuizMutation } from '../api/api';
import { errorMessage } from '../api/baseQuery';
import { Button } from '../components/Button';
import { PageSkeleton } from '../components/RequireAuth';
import { editorReducer, initEditor, type Draft } from '../editor/editorReducer';
import { PublishBar } from '../editor/PublishBar';
import { QuestionEditorCard } from '../editor/QuestionEditorCard';
import { QuestionList } from '../editor/QuestionList';
import { QuizMetaForm } from '../editor/QuizMetaForm';
import { useAutosave } from '../editor/useAutosave';
import { NotFoundPage } from './NotFoundPage';

export function EditorPage() {
  const { id = '' } = useParams();
  const { currentData: quiz, error, isFetching, refetch } = useGetQuizQuery(id);

  // The key gives every quiz its own editor state, read once from the loaded quiz.
  if (quiz) return <Editor key={quiz.id} quiz={quiz} />;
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

function Editor({ quiz }: { quiz: QuizDto }) {
  const [{ draft, selectedId, revision }, dispatch] = useReducer(editorReducer, quiz, initEditor);
  const [updateQuiz] = useUpdateQuizMutation();
  const [publishQuiz] = usePublishQuizMutation();
  const [publishing, setPublishing] = useState(false);
  const [checked, setChecked] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function save(body: Draft) {
    const wasPublished = quiz.status === 'published';
    const { status } = await updateQuiz({ id: quiz.id, body }).unwrap();
    if (wasPublished && status === 'draft') setMessage(DEMOTED);
  }
  const { status: saveStatus, flush } = useAutosave({ draft, revision, save });

  async function publish() {
    setMessage(null);
    const incomplete = publishProblems(draft).length > 0;
    setChecked(incomplete);
    if (incomplete) return;
    setPublishing(true);
    try {
      if (await flush()) await publishQuiz(quiz.id).unwrap();
      else setMessage('Not published, because the latest changes could not be saved.');
    } catch (err) {
      setMessage(errorMessage(err));
    } finally {
      setPublishing(false);
    }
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
        message={message}
        onSave={() => void flush()}
        onPublish={() => void publish()}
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
