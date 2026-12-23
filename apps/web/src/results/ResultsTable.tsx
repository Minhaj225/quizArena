import type { ResultRow } from '@quizarena/shared';
import { formatNumber } from '../game/format';

export function ResultsTable({ players }: { players: ResultRow[] }) {
  if (players.length === 0) return <p className="text-ink-soft">Nobody played this game.</p>;
  return (
    <table aria-label="Players" className="w-full">
      <thead>
        <tr className="border-b border-line text-left align-bottom text-ink-soft">
          <th className="py-2 pr-3 font-semibold">Rank</th>
          <th className="w-full py-2 pr-3 font-semibold">Nickname</th>
          <th className="py-2 pr-3 text-right font-semibold">Score</th>
          <th className="py-2 text-right font-semibold">Right answers</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line tabular-nums">
        {players.map(({ id, rank, nickname, score, correctCount }) => (
          <tr key={id}>
            <td className="py-2 pr-3 font-extrabold">{rank}</td>
            <th scope="row" className="py-2 pr-3 text-left font-semibold wrap-anywhere">
              {nickname}
            </th>
            <td className="py-2 pr-3 text-right">{formatNumber(score)}</td>
            <td className="py-2 text-right">{correctCount}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
