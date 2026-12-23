import type { RankedPlayer } from '@quizarena/shared';
import { formatNumber } from './format';

// The winner stands in the middle, but is read first.
const PLACES = [
  { order: 'order-2', step: 'bg-answer-3', small: 'min-h-44', large: 'min-h-[56vh]' },
  { order: 'order-1', step: 'bg-answer-2', small: 'min-h-32', large: 'min-h-[42vh]' },
  { order: 'order-3', step: 'bg-answer-4', small: 'min-h-24', large: 'min-h-[32vh]' },
];

export function Podium({ players, large = false }: { players: RankedPlayer[]; large?: boolean }) {
  return (
    <ol
      aria-label="Podium"
      className={`mx-auto flex w-full items-end justify-center gap-2 ${large ? 'max-w-[75vw] text-[1.4em]' : 'max-w-lg'}`}
    >
      {players.map(({ rank, nickname, score }, index) => (
        <li key={index} className={`grid min-w-0 flex-1 gap-2 text-center ${PLACES[index]?.order}`}>
          <span className="font-bold wrap-anywhere">{nickname}</span>
          <span
            className={`grid content-center rounded-t-lg p-2 text-white ${PLACES[index]?.step} ${PLACES[index]?.[large ? 'large' : 'small']}`}
          >
            <span className={`font-extrabold ${large ? 'text-[3em]' : 'text-4xl'}`}>{rank}</span>
            <span className="tabular-nums">{formatNumber(score)}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}
