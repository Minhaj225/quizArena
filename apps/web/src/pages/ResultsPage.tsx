import {
  formatPercent,
  formatSeconds,
  resultsFileName,
  type GameResultsDto,
} from '@quizarena/shared';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { useDownloadResultsMutation, useGetResultsQuery, useSendReportMutation } from '../api/api';
import { errorMessage } from '../api/baseQuery';
import { Button, buttonClass } from '../components/Button';
import { LoadFailed } from '../components/LoadFailed';
import { PageSkeleton } from '../components/RequireAuth';
import { formatDate, formatPlayers } from '../game/format';
import { QuestionStatsChart } from '../results/QuestionStatsChart';
import { ResultsTable } from '../results/ResultsTable';
import { NotFoundPage } from './NotFoundPage';

const POLL_MS = 2000;
const SLOW_MS = 15_000;

export function ResultsPage() {
  const { gameId = '' } = useParams();
  const [polling, setPolling] = useState(false);
  const { currentData, error, isFetching, refetch } = useGetResultsQuery(gameId, {
    pollingInterval: polling ? POLL_MS : 0,
    refetchOnMountOrArgChange: true,
  });
  const waiting = currentData !== undefined && currentData.state !== 'saved';
  if (waiting !== polling) setPolling(waiting);

  if (error && 'status' in error && error.status === 404) {
    return <NotFoundPage what="Game" to="/dashboard" label="Go to your quizzes" />;
  }
  // An answer stays on the page when asking again fails.
  if (currentData?.state === 'saved') return <Results results={currentData.results} />;
  if (currentData?.state === 'live') {
    return (
      <Notice title="This game is still running">
        <p className="text-lg text-ink-soft">The results appear here when it has ended.</p>
        <Link to={`/host/${gameId}`} className={buttonClass()}>
          Go to the game
        </Link>
      </Notice>
    );
  }
  if (currentData) return <Saving />;
  if (error) {
    return (
      <main className="mx-auto max-w-6xl p-4 pt-8">
        <LoadFailed error={error} disabled={isFetching} onRetry={() => void refetch()} />
      </main>
    );
  }
  return <PageSkeleton />;
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto grid max-w-lg justify-items-center gap-4 p-6 pt-24 text-center">
      <h1 className="text-3xl font-extrabold">{title}</h1>
      {children}
    </main>
  );
}

function Saving() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Notice title="Saving results…">
      <p role="status" className="text-lg text-ink-soft">
        {slow && 'This takes longer than usual. The results are safe and will appear here.'}
      </p>
    </Notice>
  );
}

function Results({ results }: { results: GameResultsDto }) {
  const { title, status, endedAt, playerCount, questionCount, totalQuestions } = results;
  const hardest = results.questions.find(({ qIndex }) => qIndex === results.hardestQIndex);
  return (
    <main className="mx-auto grid max-w-6xl grid-cols-1 gap-8 p-4 pt-8 pb-16">
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="grid min-w-0 flex-1 basis-80 gap-1">
          <h1 className="text-3xl font-extrabold wrap-anywhere">
            {title.trim() || 'Untitled quiz'}
          </h1>
          <div className="flex flex-wrap gap-x-4 text-ink-soft">
            <span>{formatDate(endedAt)}</span>
            <span>{formatPlayers(playerCount)}</span>
            {status === 'aborted' && (
              <span>{`Ended early, after ${questionCount} of ${totalQuestions} questions`}</span>
            )}
          </div>
        </div>
        <Actions results={results} />
      </div>
      <dl className="flex flex-wrap gap-x-12 gap-y-4">
        <Figure label="Right answers">{formatPercent(results.accuracy)}</Figure>
        <Figure label="Average response time">{formatSeconds(results.avgResponseMs)}</Figure>
        {hardest && (
          <div className="min-w-0 flex-1 basis-64">
            <dt className="text-ink-soft">Hardest question</dt>
            <dd className="text-lg font-bold wrap-anywhere">
              {hardest.question.text} ({formatPercent(hardest.accuracy)} right)
            </dd>
          </div>
        )}
      </dl>
      <div className="grid grid-cols-1 gap-x-12 gap-y-8 lg:grid-cols-2">
        <section className="grid content-start gap-3">
          <h2 className="text-xl font-extrabold">Right answers per question</h2>
          <QuestionStatsChart questions={results.questions} />
        </section>
        <section className="grid content-start gap-3">
          <h2 className="text-xl font-extrabold">Players</h2>
          <ResultsTable players={results.players} />
        </section>
      </div>
    </main>
  );
}

function Figure({ label, children }: { label: string; children: string }) {
  return (
    <div>
      <dt className="text-ink-soft">{label}</dt>
      <dd className="text-3xl font-extrabold tabular-nums">{children}</dd>
    </div>
  );
}

function Actions({ results }: { results: GameResultsDto }) {
  const { id, code, endedAt, emailEnabled } = results;
  const [download, downloading] = useDownloadResultsMutation();
  const [sendReport, sending] = useSendReportMutation();
  const error = downloading.error ?? sending.error;

  // `isLoading` disables a button a moment too late to stop a fast double click.
  const busy = useRef({ download: false, email: false });
  async function once(what: 'download' | 'email', action: () => Promise<unknown>) {
    if (busy.current[what]) return;
    busy.current[what] = true;
    if (downloading.isError) downloading.reset();
    if (sending.isError) sending.reset();
    await action();
    busy.current[what] = false;
  }

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          disabled={downloading.isLoading}
          onClick={() =>
            void once('download', () => download({ id, fileName: resultsFileName(code, endedAt) }))
          }
        >
          Download CSV
        </Button>
        {emailEnabled && !sending.isSuccess && (
          <Button
            tone="secondary"
            disabled={sending.isLoading}
            onClick={() => void once('email', () => sendReport(id))}
          >
            Email me the report
          </Button>
        )}
        <p role="status" className="empty:absolute">
          {sending.isSuccess && 'Report is on its way'}
        </p>
      </div>
      {!emailEnabled && (
        <p className="text-ink-soft">Email reports are not set up on this server</p>
      )}
      {error && (
        <p role="alert" className="text-answer-1">
          {errorMessage(error)}
        </p>
      )}
    </div>
  );
}
