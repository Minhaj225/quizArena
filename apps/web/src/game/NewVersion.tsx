import { Button } from '../components/Button';

/** Shown when the server refuses the connection for good. Only reloading the page helps. */
export function NewVersion({ error }: { error: string | null }) {
  return (
    <main className="grid min-h-dvh place-content-center justify-items-center gap-4 p-6 text-center">
      <h1 className="text-2xl font-extrabold">
        {error === 'PROTOCOL_MISMATCH'
          ? 'New version available — refresh'
          : 'The server refused the connection'}
      </h1>
      <Button onClick={() => window.location.reload()}>Refresh</Button>
    </main>
  );
}
