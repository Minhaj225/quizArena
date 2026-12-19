/** Client send time, server time, client receive time (all in ms). */
export type ClockSample = { t0: number; serverNow: number; t1: number };

export function sampleOffset({ t0, serverNow, t1 }: ClockSample): {
  offsetMs: number;
  rttMs: number;
} {
  const rttMs = t1 - t0;
  return { rttMs, offsetMs: serverNow - (t0 + rttMs / 2) };
}

/** The lowest-RTT sample has the smallest possible asymmetry error. */
export function bestOffset(samples: ClockSample[]): { offsetMs: number; rttMs: number } | null {
  let best: { offsetMs: number; rttMs: number } | null = null;
  for (const sample of samples) {
    const candidate = sampleOffset(sample);
    if (!best || candidate.rttMs < best.rttMs) best = candidate;
  }
  return best;
}
