import { appendFileSync } from 'node:fs';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { threadId } from 'node:worker_threads';
import { playPlayer } from './player.js';

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing. Start the load test with run.ts.`);
  return value;
};

const RESOLUTION_MS = 10;
const lag = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
lag.enable();
let players = 0;

/** Artillery calls this once for every simulated player. */
export async function play(
  _context: unknown,
  events: { emit: (kind: 'histogram' | 'counter', name: string, value: number) => void },
): Promise<void> {
  const record = await playPlayer({
    target: env('LOADTEST_TARGET'),
    code: env('LOADTEST_CODE'),
    bypass: process.env.LOADTEST_BYPASS ?? '',
    nickname: `Player ${threadId}-${(players += 1)}`,
    // Counts from the last join on: starting up is not part of the measurement.
    onJoined: () => lag.reset(),
    onAck: (ms) => events.emit('histogram', 'answer_ack_ms', ms),
  });
  if (record.joinError) events.emit('counter', `join_error.${record.joinError}`, 1);
  const lagP99Ms = Math.max(0, lag.percentile(99) / 1e6 - RESOLUTION_MS);
  // The game is over by now, so that writing disturbs nothing.
  appendFileSync(env('LOADTEST_RECORDS'), `${JSON.stringify({ lagP99Ms, record })}\n`);
}
