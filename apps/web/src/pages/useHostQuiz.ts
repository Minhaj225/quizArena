import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useCreateGameMutation } from '../api/api';
import { errorMessage } from '../api/baseQuery';

/** Creates a game from a published quiz and opens its control page. */
export function useHostQuiz() {
  const navigate = useNavigate();
  const [createGame] = useCreateGameMutation();
  const [state, setState] = useState<{ hosting: boolean; error: string | null }>({
    hosting: false,
    error: null,
  });
  // State disables the button a moment too late to stop a fast double click.
  const started = useRef(false);

  /** `prepare` runs first and can call the whole thing off. */
  async function hostQuiz(quizId: string, prepare?: () => Promise<boolean>) {
    if (started.current) return;
    started.current = true;
    setState({ hosting: true, error: null });
    let error: string | null = null;
    if (!prepare || (await prepare())) {
      const result = await createGame(quizId);
      // Stays locked after a success, until the control page has replaced this one.
      if (result.data) return void navigate(`/host/${result.data.gameId}`);
      error = errorMessage(result.error);
    }
    started.current = false;
    setState({ hosting: false, error });
  }

  return { ...state, hostQuiz };
}
