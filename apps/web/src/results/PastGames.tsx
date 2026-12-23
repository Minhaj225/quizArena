import type { GameSummaryDto } from '@quizarena/shared';
import { Link } from 'react-router';
import { useListGamesQuery } from '../api/api';
import { LoadFailed } from '../components/LoadFailed';
import { formatDate, formatPlayers } from '../game/format';

/** The games a host has run, newest first. */
export function PastGames() {
  // A game may have ended since the last visit, and nothing in this browser knows about it.
  const { data, error, isFetching, refetch } = useListGamesQuery(undefined, {
    refetchOnMountOrArgChange: true,
  });
  return (
    <section className="grid gap-4 pt-6">
      <h2 className="text-2xl font-extrabold">Past games</h2>
      {data ? (
        <GameList games={data} />
      ) : error ? (
        <LoadFailed error={error} disabled={isFetching} onRetry={() => void refetch()} />
      ) : (
        <div
          role="status"
          aria-label="Loading past games"
          className="h-20 bg-line/40 motion-safe:animate-pulse"
        />
      )}
    </section>
  );
}

function GameList({ games }: { games: GameSummaryDto[] }) {
  if (games.length === 0) {
    return <p className="text-ink-soft">Results appear here when a game has ended.</p>;
  }
  return (
    <ul aria-label="Past games" className="divide-y divide-line border-y border-line">
      {games.map(({ id, title, status, endedAt, playerCount }) => (
        <li key={id} className="grid gap-1 py-4">
          <Link
            to={`/games/${id}`}
            className="justify-self-start text-lg font-bold wrap-anywhere hover:underline"
          >
            {title.trim() || 'Untitled quiz'}
          </Link>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-ink-soft">
            <span>{formatDate(endedAt)}</span>
            <span>{formatPlayers(playerCount)}</span>
            {status === 'aborted' && <span>Ended early</span>}
          </div>
        </li>
      ))}
    </ul>
  );
}
