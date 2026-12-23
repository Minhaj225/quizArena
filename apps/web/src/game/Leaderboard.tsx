import type { RankedPlayer } from '@quizarena/shared';
import { formatNumber } from './format';

export function Leaderboard({
  players,
  className = 'divide-line',
}: {
  players: RankedPlayer[];
  className?: string;
}) {
  return (
    <ol aria-label="Leaderboard" className={`divide-y ${className}`}>
      {players.map(({ rank, nickname, score }, index) => (
        <li key={index} className="flex items-baseline gap-[1em] py-[0.25em] leading-tight">
          <span className="w-[1.5em] text-right font-extrabold tabular-nums">{rank}</span>
          <span className="min-w-0 flex-1 truncate font-semibold">{nickname}</span>
          <span className="tabular-nums">{formatNumber(score)}</span>
        </li>
      ))}
    </ol>
  );
}
