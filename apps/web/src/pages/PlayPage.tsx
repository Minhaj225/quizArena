import { useEffect, useRef, useState, type ReactNode, type SubmitEvent } from 'react';
import { Link, useParams } from 'react-router';
import { useGetRoomQuery } from '../api/api';
import { errorMessage } from '../api/baseQuery';
import { Button, buttonClass } from '../components/Button';
import { Field } from '../components/Field';
import { PageSkeleton } from '../components/RequireAuth';
import { CodeForm } from '../game/CodeForm';
import { ConnectionBanner } from '../game/ConnectionBanner';
import { gameActions, isPlayer } from '../game/gameSlice';
import { joinGame, leaveGame, rejoinGame } from '../game/gameThunks';
import { NewVersion } from '../game/NewVersion';
import { PlayerGame } from '../game/PlayerGame';
import { loadSeat } from '../game/seatStore';
import { useAppDispatch, useAppSelector } from '../store';

export function PlayPage() {
  const { code } = useParams();
  if (code === undefined) {
    return (
      <Page>
        <h1 className="text-3xl font-extrabold">Join a game</h1>
        <CodeForm />
      </Page>
    );
  }
  return <Play key={code} code={code} />;
}

function Page({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-6 p-6">
      <Link to="/" className="text-lg font-extrabold">
        QuizArena
      </Link>
      {children}
    </main>
  );
}

function Play({ code }: { code: string }) {
  const dispatch = useAppDispatch();
  const { snapshot, notice } = useAppSelector((state) => state.game);
  const { status, lastError } = useAppSelector((state) => state.connection);
  const [comingBack, setComingBack] = useState(() => loadSeat(code) !== null);

  useEffect(() => {
    // Read again instead of using the state: this runs once, for the first render.
    dispatch(rejoinGame(code));
    return () => void dispatch(leaveGame());
  }, [dispatch, code]);

  if (status === 'error') return <NewVersion error={lastError} />;
  if (notice === 'KICKED') {
    return (
      <Page>
        <h1 className="text-3xl font-extrabold">You were removed by the host</h1>
        <Link to="/" className={buttonClass('secondary')}>
          Go to the start page
        </Link>
      </Page>
    );
  }
  if (notice) {
    return (
      <Page>
        <h1 className="text-3xl font-extrabold">We couldn't get you back in</h1>
        <p className="text-lg text-ink-soft">The game may be over, or your place in it is gone.</p>
        <Button
          onClick={() => {
            setComingBack(false);
            dispatch(gameActions.reset());
          }}
        >
          Join again
        </Button>
      </Page>
    );
  }
  return (
    <>
      <ConnectionBanner />
      {snapshot && isPlayer(snapshot) ? (
        <PlayerGame snapshot={snapshot} />
      ) : comingBack ? (
        <PageSkeleton />
      ) : (
        <Join code={code} />
      )}
    </>
  );
}

function Join({ code }: { code: string }) {
  const { data: room, error, isFetching, refetch } = useGetRoomQuery(code);
  if (room?.exists && !room.locked) return <NicknameForm code={code} />;
  if (!room && !error) return <PageSkeleton />;
  return (
    <Page>
      {error ? (
        <p role="alert" className="text-lg">
          {errorMessage(error)}
        </p>
      ) : (
        <h1 className="text-3xl font-extrabold">
          {room?.locked ? 'The host has locked this room' : `No game with code ${code}`}
        </h1>
      )}
      <Button tone="secondary" disabled={isFetching} onClick={() => void refetch()}>
        Try again
      </Button>
      <CodeForm />
    </Page>
  );
}

function NicknameForm({ code }: { code: string }) {
  const dispatch = useAppDispatch();
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [joining, setJoining] = useState(false);
  // State disables the button a moment too late to stop a fast double click.
  const sent = useRef(false);

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sent.current) return;
    const nickname = new FormData(event.currentTarget).get('nickname') as string;
    sent.current = true;
    setJoining(true);
    setError(null);
    const result = await dispatch(joinGame({ code, nickname }));
    sent.current = false;
    setJoining(false);
    if (!result.ok) setError(result);
  }

  const aboutName = error?.code === 'NICKNAME_TAKEN' || error?.code === 'NICKNAME_REJECTED';
  return (
    <Page>
      <h1 className="text-3xl font-extrabold">What should we call you?</h1>
      <form noValidate onSubmit={(event) => void handleSubmit(event)} className="grid gap-4">
        <Field
          label="Nickname"
          name="nickname"
          autoComplete="off"
          maxLength={40}
          error={aboutName ? error.message : undefined}
        />
        {error && !aboutName && (
          <p role="alert" className="text-answer-1">
            {error.message}
          </p>
        )}
        <Button type="submit" disabled={joining} className="min-h-14 text-lg">
          Join game
        </Button>
      </form>
    </Page>
  );
}
