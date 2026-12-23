import type { HostSnapshot, LobbyPlayer } from '@quizarena/shared';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { Button, buttonClass } from '../components/Button';
import { PageSkeleton } from '../components/RequireAuth';
import { ConnectionBanner } from '../game/ConnectionBanner';
import { Countdown } from '../game/Countdown';
import { formatCode } from '../game/format';
import { isPlayer } from '../game/gameSlice';
import {
  attachHost,
  closeQuestion,
  endGame,
  kickPlayer,
  leaveGame,
  nextQuestion,
  setLocked,
  startGame,
} from '../game/gameThunks';
import { Leaderboard } from '../game/Leaderboard';
import { NewVersion } from '../game/NewVersion';
import { Podium } from '../game/Podium';
import { useAppDispatch, useAppSelector } from '../store';
import { NotFoundPage } from './NotFoundPage';

export function HostPage() {
  const { gameId = '' } = useParams();
  const dispatch = useAppDispatch();
  const { snapshot, notice } = useAppSelector((state) => state.game);
  const { status, lastError } = useAppSelector((state) => state.connection);

  useEffect(() => {
    dispatch(attachHost({ gameId, role: 'control' }));
    return () => void dispatch(leaveGame());
  }, [dispatch, gameId]);

  if (status === 'error') return <NewVersion error={lastError} />;
  if (notice) return <NotFoundPage what="Game" to="/dashboard" label="Go to your quizzes" />;
  return (
    <>
      <ConnectionBanner />
      {snapshot && !isPlayer(snapshot) ? <Control snapshot={snapshot} /> : <PageSkeleton />}
    </>
  );
}

type Command = ReturnType<typeof startGame>;

function Control({ snapshot }: { snapshot: HostSnapshot }) {
  const { gameId, code, title, phase, locked, playerCount, players, podium } = snapshot;
  const dispatch = useAppDispatch();
  const online = useAppSelector((state) => state.connection.status === 'connected');
  const [error, setError] = useState<string | null>(null);

  // Repeating a command is harmless, so the buttons need no lock against double clicks.
  async function run(command: Command) {
    setError(null);
    const result = await dispatch(command);
    if (!result.ok) setError(result.message);
  }

  if (phase === 'ENDED') {
    return (
      <main className="mx-auto grid max-w-3xl gap-8 p-4 pt-8 text-center">
        <h1 className="text-3xl font-extrabold wrap-anywhere">{title}</h1>
        <p className="sr-only">{formatCode(code)}</p>
        <Podium players={podium ?? []} />
        <p className="text-ink-soft">
          Results are not saved yet. Note down what you need before you close this page.
        </p>
        <Link to="/dashboard" className={buttonClass('primary', 'justify-self-center')}>
          Go to your quizzes
        </Link>
      </main>
    );
  }
  return (
    <main className="mx-auto grid max-w-6xl grid-cols-1 gap-6 p-4 pt-6">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-60">
          <h1 className="text-xl font-extrabold wrap-anywhere">{title}</h1>
          <p className="text-ink-soft">
            Game code{' '}
            <strong className="text-2xl font-extrabold text-ink tabular-nums">
              {formatCode(code)}
            </strong>
          </p>
        </div>
        <Button tone="secondary" disabled={!online} onClick={() => void run(setLocked(!locked))}>
          {locked ? 'Unlock room' : 'Lock room'}
        </Button>
        <Link
          to={`/projector/${gameId}`}
          target="_blank"
          rel="noopener"
          className={buttonClass('secondary')}
        >
          Open projector
        </Link>
        {phase !== 'LOBBY' && (
          <Button
            tone="danger"
            disabled={!online}
            onClick={() => {
              if (window.confirm('End the game now? Everyone goes to the podium.'))
                void run(endGame());
            }}
          >
            End game
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-answer-1">
          {error}
        </p>
      )}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        {phase === 'LOBBY' ? (
          <section className="grid content-start justify-items-start gap-4">
            <p className="text-lg">
              {playerCount === 0
                ? 'Nobody has joined yet. Open the projector so that everyone sees the code.'
                : 'Start when everyone is in. People can still join later.'}
            </p>
            <Button
              className="min-h-14 px-8 text-lg"
              disabled={!online || playerCount === 0}
              onClick={() => void run(startGame())}
            >
              Start game
            </Button>
          </section>
        ) : (
          <Running
            snapshot={snapshot}
            online={online}
            onClose={() => void run(closeQuestion())}
            onNext={() => void run(nextQuestion())}
          />
        )}
        <section className="grid content-start gap-3">
          <h2 className="font-bold">{playerCount === 1 ? '1 player' : `${playerCount} players`}</h2>
          <PlayerChips
            players={players}
            disabled={!online}
            onKick={({ id, nickname }) => {
              if (window.confirm(`Remove ${nickname}? They cannot come back with this name.`))
                void run(kickPlayer(id));
            }}
          />
        </section>
      </div>
    </main>
  );
}

function Running(props: {
  snapshot: HostSnapshot;
  online: boolean;
  onClose: () => void;
  onNext: () => void;
}) {
  const { snapshot, online } = props;
  const { phase, qIndex, total, question, answered, expected, top } = snapshot;
  const asking = phase === 'QUESTION';
  return (
    <section className="grid content-start gap-5">
      <div className="flex items-center gap-4">
        <p className="flex-1 text-ink-soft">
          Question {qIndex + 1} of {total}
        </p>
        {asking && question && (
          <Countdown key={qIndex} endsAt={question.endsAt} className="text-3xl" />
        )}
      </div>
      <h2 className="text-2xl font-bold wrap-anywhere">{question?.text}</h2>
      <p className="text-lg tabular-nums">
        {answered} of {expected} answered
      </p>
      {/* Both always stand in the same place. Otherwise a double click on the first would hit the
          second as soon as it appears, and skip a reveal. */}
      <div className="flex flex-wrap gap-3">
        <Button
          tone="secondary"
          className="min-h-14 px-6 text-lg"
          disabled={!online || !asking}
          onClick={props.onClose}
        >
          Close now
        </Button>
        <Button
          className="min-h-14 px-6 text-lg"
          disabled={!online || asking}
          onClick={props.onNext}
        >
          {qIndex + 1 === total ? 'Show podium' : 'Next question'}
        </Button>
      </div>
      {!asking && top.length > 0 && (
        <div>
          <h2 className="font-bold">Top {top.length}</h2>
          <Leaderboard players={top} />
        </div>
      )}
    </section>
  );
}

function PlayerChips(props: {
  players: LobbyPlayer[];
  disabled: boolean;
  onKick: (player: LobbyPlayer) => void;
}) {
  return (
    <ul aria-label="Players" className="flex max-h-[60dvh] flex-wrap gap-2 overflow-y-auto">
      {props.players.map((player) => (
        <li
          key={player.id}
          className={`flex max-w-full items-center rounded-lg border border-line pl-3 ${
            player.connected ? 'bg-white' : 'text-ink-soft'
          }`}
        >
          <span className="truncate font-semibold">{player.nickname}</span>
          {!player.connected && <span className="ml-1.5 text-sm">(disconnected)</span>}
          <button
            type="button"
            aria-label={`Remove ${player.nickname}`}
            disabled={props.disabled}
            onClick={() => props.onKick(player)}
            className="grid size-11 shrink-0 place-items-center text-xl text-ink-soft hover:text-answer-1 disabled:opacity-50"
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}
