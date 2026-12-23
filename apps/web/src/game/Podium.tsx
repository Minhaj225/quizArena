import type { RankedPlayer } from '@quizarena/shared';
import { formatNumber } from './format';

// The winner stands in the middle, but is read first.
const PLACES = [
  { order: 'order-2', step: 'min-h-44 bg-answer-3' },
  { order: 'order-1', step: 'min-h-32 bg-answer-2' },
  { order: 'order-3', step: 'min-h-24 bg-answer-4' },
];

export function Podium({ players, large = false }: { players: RankedPlayer[]; large?: boolean }) {
  return (
    <ol
      aria-label="Podium"
      className={`mx-auto flex w-full items-end justify-center gap-2 ${large ? 'max-w-6xl text-4xl' : 'max-w-lg'}`}
    >
      {players.map(({ rank, nickname, score }, index) => (
        <li key={index} className={`grid min-w-0 flex-1 gap-2 text-center ${PLACES[index]?.order}`}>
          <span className="font-bold wrap-anywhere">{nickname}</span>
          <span
            className={`grid content-center rounded-t-lg p-2 text-white ${PLACES[index]?.step}`}
          >
            <span className={`font-extrabold ${large ? 'text-7xl' : 'text-4xl'}`}>{rank}</span>
            <span className="tabular-nums">{formatNumber(score)}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}
