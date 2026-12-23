import { useEffect, useState } from 'react';
import { useAppSelector } from '../store';

const BACK_ONLINE_MS = 2500;

/** Says that the connection was lost, and for a moment that it is back. */
export function ConnectionBanner({ large = false }: { large?: boolean }) {
  const status = useAppSelector((state) => state.connection.status);
  const [lost, setLost] = useState(false);
  if (status === 'reconnecting' && !lost) setLost(true);

  useEffect(() => {
    if (status !== 'connected' || !lost) return;
    const timer = setTimeout(() => setLost(false), BACK_ONLINE_MS);
    return () => clearTimeout(timer);
  }, [status, lost]);

  const online = status === 'connected';
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 top-0 z-10 text-center">
      {lost && (
        <p
          className={`p-2 font-semibold ${large ? 'text-[2rem]' : ''} ${
            online ? 'animate-fade-late bg-answer-2 text-white' : 'bg-amber-300 text-ink'
          }`}
        >
          {online ? 'Back online' : 'Reconnecting…'}
        </p>
      )}
    </div>
  );
}
