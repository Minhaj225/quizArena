import type { HostSnapshot, LobbyPlayer, PublicQuestion } from '@quizarena/shared';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button, buttonClass } from '../components/Button';
import { Countdown } from '../game/Countdown';
import { formatCode, formatPlayers } from '../game/format';
import {
  closeQuestion,
  endGame,
  kickPlayer,
  nextQuestion,
  setLocked,
  startGame,
} from '../game/gameThunks';
import { HostGame } from '../game/HostGame';
import { Leaderboard } from '../game/Leaderboard';
import { Podium } from '../game/Podium';
import { useCountdown } from '../game/useCountdown';
import { useAppDispatch, useAppSelector } from '../store';

export function HostPage() {
  return <HostGame role="control">{(snapshot) => <Control snapshot={snapshot} />}</HostGame>;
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
        <div className="flex flex-wrap justify-center gap-3">
          <Link to={`/games/${gameId}`} className={buttonClass()}>
            See results
          </Link>
          <Link to="/dashboard" className={buttonClass('secondary')}>
            Go to your quizzes
          </Link>
        </div>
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
          <h2 className="font-bold">{formatPlayers(playerCount)}</h2>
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

function TimeLeft({ question }: { question: PublicQuestion }) {
  const getReady = useCountdown(question.startsAt);
  if (!getReady.done) return <p className="text-lg">Get ready</p>;
  return <Countdown endsAt={question.endsAt} className="text-3xl" />;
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
        {asking && question && <TimeLeft key={qIndex} question={question} />}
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
