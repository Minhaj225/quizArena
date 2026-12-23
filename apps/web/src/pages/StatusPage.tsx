import { useEffect } from 'react';
import { connectionActions, type ConnectionState } from '../store/connectionSlice';
import { useAppDispatch, useAppSelector } from '../store';

function describeStatus({ status, lastError }: ConnectionState) {
  switch (status) {
    case 'connected':
      return { label: 'Connected', tone: 'bg-green-100 text-green-900' };
    case 'connecting':
      return { label: 'Connecting…', tone: 'bg-amber-100 text-amber-900' };
    case 'reconnecting':
      return { label: 'Reconnecting…', tone: 'bg-amber-100 text-amber-900' };
    case 'error':
      return {
        label:
          lastError === 'PROTOCOL_MISMATCH'
            ? 'A new version is available — refresh'
            : 'Connection failed',
        tone: 'bg-red-100 text-red-900',
      };
    case 'idle':
      return { label: 'Not connected', tone: 'bg-slate-200 text-slate-900' };
  }
}

export function StatusPage() {
  const connection = useAppSelector((state) => state.connection);
  const dispatch = useAppDispatch();
  const { label, tone } = describeStatus(connection);
  const { status, instance, rttMs, offsetMs } = connection;

  // Here and not at startup, so the host pages do not hold a socket they never use.
  useEffect(() => {
    if (status === 'idle') dispatch(connectionActions.connectRequested('play'));
  }, [dispatch, status]);

  const rows = [
    ['Server instance', instance ?? '–'],
    ['Round trip', rttMs === null ? '–' : `${Math.round(rttMs)} ms`],
    ['Clock offset', offsetMs === null ? '–' : `${Math.round(offsetMs)} ms`],
  ] as const;

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 p-6">
      <h1 className="text-2xl font-bold">QuizArena — connection check</h1>
      <p
        role="status"
        aria-live="polite"
        className={`rounded-full px-4 py-2 text-center font-semibold ${tone}`}
      >
        {label}
      </p>
      <dl className="divide-y divide-slate-200 rounded-lg border border-slate-200">
        {rows.map(([term, value]) => (
          <div key={term} className="flex justify-between gap-4 p-4">
            <dt className="text-slate-600">{term}</dt>
            <dd className="font-mono">{value}</dd>
          </div>
        ))}
      </dl>
      <button
        type="button"
        onClick={() => dispatch(connectionActions.connectRequested('play'))}
        className="rounded-lg bg-indigo-700 px-4 py-3 font-semibold text-white focus-visible:outline-4 focus-visible:outline-indigo-400"
      >
        Reconnect
      </button>
    </main>
  );
}
