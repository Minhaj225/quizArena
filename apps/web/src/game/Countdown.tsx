import { useCountdown } from './useCountdown';

const ANNOUNCED = [10, 5];

/** The seconds left to answer. Screen readers hear it twice, not every second. */
export function Countdown({ endsAt, className = '' }: { endsAt: number; className?: string }) {
  const { secondsLeft } = useCountdown(endsAt);
  return (
    <>
      <span
        role="timer"
        aria-label={`${secondsLeft} seconds`}
        className={`font-extrabold tabular-nums ${secondsLeft <= 5 ? 'text-answer-1' : ''} ${className}`}
      >
        {secondsLeft}
      </span>
      <span aria-live="polite" data-testid="countdown-announcement" className="sr-only">
        {ANNOUNCED.includes(secondsLeft) ? `${secondsLeft} seconds left` : ''}
      </span>
    </>
  );
}
