import { GAME_LIMITS } from '@quizarena/shared';
import type { PlayerRecord, Recording } from './recording.js';

export type Distribution = {
  n: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
};

export type Summary = {
  gameId: string;
  target: string;
  startedAt: string;
  players: { requested: number; joined: number; finished: number; disconnects: number };
  /** `answer:submit` sent → ack received. Accepted answers only, repeated attempts included. */
  ackMs: Distribution;
  /** Server time of the reveal → `leaderboard:update` received, corrected by the clock sync. */
  fanOutMs: Distribution;
  /** First → last player to receive the same `question:show`. */
  skewMs: { perQuestion: (number | null)[]; median: number | null; max: number | null };
  /** Planned end → reveal, for every question: how late the server's timers are. */
  timerLateMs: { median: number | null; max: number | null };
  answers: Record<string, number>;
  /** Accepted, although the connection broke between sending and the ack. */
  interruptedAnswers: number;
  latecomer: Record<string, number>;
  loaderLagP99Ms: number;
};

const ascending = (values: number[]) => [...values].sort((a, b) => a - b);

/** Nearest rank, so the result is always a value that was measured. `sorted` is ascending. */
export function percentile(sorted: number[], p: number): number | null {
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] ?? null;
}

function distribution(values: number[]): Distribution {
  const sorted = ascending(values);
  const at = (p: number) => percentile(sorted, p);
  return { n: sorted.length, p50: at(50), p95: at(95), p99: at(99), max: at(100) };
}

function count(codes: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const code of codes) counts[code] = (counts[code] ?? 0) + 1;
  return counts;
}

export const wasAccepted = ({ code }: { code: string }) => code === 'OK' || code === 'DUPLICATE';
/** Fair when the connection was down. Otherwise the server or the load generator is too slow. */
const TOO_LATE = ['WINDOW_CLOSED', 'NOT_SENT'];
const joined = (run: Recording): PlayerRecord[] => run.players.filter((p) => p.playerId !== null);

export function summarise(run: Recording): Summary {
  const players = joined(run);
  const answers = players.flatMap((player) => player.answers);
  const perQuestion = run.questions.map(({ qIndex }) => {
    const seen = players.flatMap((p) => p.shows.filter((s) => s.qIndex === qIndex));
    const at = ascending(seen.map((show) => show.at));
    const [first, last] = [at[0], at.at(-1)];
    return first === undefined || last === undefined ? null : last - first;
  });
  const skew = distribution(perQuestion.filter((ms) => ms !== null));
  const late = distribution(run.questions.map((q) => q.revealAt - q.endsAt));
  return {
    gameId: run.gameId,
    target: run.target,
    startedAt: run.startedAt,
    players: {
      requested: run.requested,
      joined: players.length,
      finished: players.filter((player) => player.ended).length,
      disconnects: players.reduce((sum, player) => sum + player.disconnects, 0),
    },
    ackMs: distribution(answers.filter(wasAccepted).flatMap(({ ackMs }) => ackMs ?? [])),
    fanOutMs: distribution(
      players.flatMap((player) =>
        player.leaderboards.map(({ at, revealAt }) => at + player.offsetMs - revealAt),
      ),
    ),
    skewMs: { perQuestion, median: skew.p50, max: skew.max },
    timerLateMs: { median: late.p50, max: late.max },
    answers: count(answers.map(({ code }) => code)),
    interruptedAnswers: answers.filter((a) => a.interrupted && wasAccepted(a)).length,
    latecomer: count(run.latecomer.answers.map(({ code }) => code)),
    loaderLagP99Ms: run.loaderLagP99Ms,
  };
}

const people = (n: number) => (n === 1 ? '1 player' : `${n} players`);
const listed = (counts: Record<string, number>) =>
  Object.entries(counts)
    .map(([what, n]) => `${what} × ${n}`)
    .join(', ');

/** What makes the numbers of a run worthless, or the server wrong. Empty: a clean run. */
export function problems(run: Recording): string[] {
  const found: string[] = [];
  const players = joined(run);
  if (players.length < run.requested) {
    const reasons = count(run.players.flatMap(({ joinError }) => joinError ?? []));
    const why = Object.keys(reasons).length > 0 ? `: ${listed(reasons)}` : '';
    found.push(`Only ${players.length} of ${run.requested} players joined${why}`);
  }
  const lost = players.filter((player) => !player.ended).length;
  if (lost > 0) found.push(`${people(lost)} did not reach the end of the game`);

  // A player whose connection drops may miss a message. What counts then is that nothing is lost,
  // which is for the verifier to say.
  const steady = players.filter((player) => player.disconnects === 0);
  for (const { qIndex } of run.questions) {
    const missed = steady.filter((p) => !p.shows.some((show) => show.qIndex === qIndex)).length;
    if (missed > 0) found.push(`Question ${qIndex + 1} never reached ${people(missed)}`);
    const boards = steady.filter((p) => !p.leaderboards.some((l) => l.qIndex === qIndex)).length;
    if (boards > 0) {
      found.push(`The leaderboard of question ${qIndex + 1} never reached ${people(boards)}`);
    }
    const silent = steady.filter((p) => !p.answers.some((a) => a.qIndex === qIndex)).length;
    if (silent > 0) found.push(`${people(silent)} did not answer question ${qIndex + 1}`);
  }
  const refused = players
    .flatMap((player) => player.answers)
    .filter((a) => !wasAccepted(a) && !(a.interrupted && TOO_LATE.includes(a.code)));
  if (refused.length > 0) {
    found.push(`Answers did not count: ${listed(count(refused.map(({ code }) => code)))}`);
  }

  const late = run.latecomer.answers;
  if (late.some(wasAccepted)) found.push('A late answer was accepted');
  if (late.length < run.questions.length && run.latecomer.disconnects === 0) {
    found.push(`The latecomer tried only ${late.length} of ${run.questions.length} questions`);
  }
  return found;
}

/** What the numbers leave out, because players without a connection miss things. */
export function notes(run: Recording): string[] {
  const players = joined(run);
  const expected = players.length * run.questions.length;
  const answers = players.flatMap((player) => player.answers).filter(wasAccepted).length;
  const boards = players.reduce((sum, player) => sum + player.leaderboards.length, 0);
  const found: string[] = [];
  if (answers < expected) {
    found.push(`${answers} of ${expected} answers counted. The latencies leave out the others`);
  }
  if (boards < expected) {
    found.push(`${boards} of ${expected} leaderboards arrived. The fan-out leaves out the others`);
  }
  return found;
}

const ms = (value: number | null) => (value === null ? 'none' : `${value.toFixed(1)} ms`);

export function formatSummary(summary: Summary): string {
  const { players, ackMs, fanOutMs, skewMs, timerLateMs } = summary;
  const row = (name: string, d: Distribution) =>
    `${name.padEnd(26)} p50 ${ms(d.p50)}  p95 ${ms(d.p95)}  p99 ${ms(d.p99)}  max ${ms(d.max)}  (n = ${d.n})`;
  return [
    `Game ${summary.gameId} on ${summary.target}`,
    `Players                    ${players.joined} of ${players.requested} joined, ${players.finished} reached the end, ${players.disconnects} disconnects`,
    row('Answer ack', ackMs),
    row('Reveal fan-out', fanOutMs),
    `Question broadcast skew    median ${ms(skewMs.median)}  max ${ms(skewMs.max)}  (${skewMs.perQuestion.length} questions)`,
    `Question timer lateness    median ${ms(timerLateMs.median)}  max ${ms(timerLateMs.max)}`,
    `Answers                    ${listed(summary.answers) || 'none'}, ${summary.interruptedAnswers} accepted after a lost connection`,
    `Late answers on purpose    ${listed(summary.latecomer) || 'none'}`,
    `Load generator lag p99     ${ms(summary.loaderLagP99Ms)}`,
  ].join('\n');
}

/** The server takes this many joins a minute from one address without a bypass token. */
export const JOINS_WITHOUT_BYPASS = 60;
export const MAX_PLAYERS = GAME_LIMITS.players - 1;
