import type { HostRole, HostSnapshot } from '@quizarena/shared';
import { useEffect, type ReactNode } from 'react';
import { useParams } from 'react-router';
import { PageSkeleton } from '../components/RequireAuth';
import { NotFoundPage } from '../pages/NotFoundPage';
import { useAppDispatch, useAppSelector } from '../store';
import { ConnectionBanner } from './ConnectionBanner';
import { isPlayer } from './gameSlice';
import { attachHost, leaveGame } from './gameThunks';
import { NewVersion } from './NewVersion';

/** Connects a host's page to the game in its address, and draws it once its state is known. */
export function HostGame(props: {
  role: HostRole;
  children: (snapshot: HostSnapshot) => ReactNode;
}) {
  const { role, children } = props;
  const { gameId = '' } = useParams();
  const dispatch = useAppDispatch();
  const { snapshot, notice } = useAppSelector((state) => state.game);
  const { status, lastError } = useAppSelector((state) => state.connection);

  useEffect(() => {
    dispatch(attachHost({ gameId, role }));
    return () => void dispatch(leaveGame());
  }, [dispatch, gameId, role]);

  if (status === 'error') return <NewVersion error={lastError} />;
  if (notice) return <NotFoundPage what="Game" to="/dashboard" label="Go to your quizzes" />;
  return (
    <>
      <ConnectionBanner large={role === 'projector'} />
      {snapshot && !isPlayer(snapshot) ? children(snapshot) : <PageSkeleton />}
    </>
  );
}
