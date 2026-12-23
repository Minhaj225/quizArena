import type { ClockSample } from '@quizarena/shared';
import { describe, expect, it } from 'vitest';
import { connectionActions as actions, connectionReducer } from '../src/store/connectionSlice';

const sample = (rtt: number, offset: number): ClockSample => ({
  t0: 1000,
  serverNow: 1000 + rtt / 2 + offset,
  t1: 1000 + rtt,
});

const reduce = (...list: Parameters<typeof connectionReducer>[1][]) =>
  list.reduce(connectionReducer, connectionReducer(undefined, { type: 'init' }));

describe('connectionSlice', () => {
  it('reports rtt and offset from the fastest sample, and who answered last', () => {
    const state = reduce(
      actions.connected(),
      actions.syncSampled({ sample: sample(200, 9), instance: 'server-1' }),
      actions.syncSampled({ sample: sample(50, 3), instance: 'server-2' }),
    );
    expect(state).toMatchObject({ rttMs: 50, offsetMs: 3, instance: 'server-2' });
  });

  it('keeps only the last 5 samples', () => {
    const state = reduce(
      ...[1, 2, 3, 4, 5, 6, 7].map((n) =>
        actions.syncSampled({ sample: sample(n * 10, n), instance: 's' }),
      ),
    );
    expect(state.samples).toHaveLength(5);
    expect(state.rttMs).toBe(30);
  });

  it('forgets samples from the previous connection, which may have been another server', () => {
    const state = reduce(
      actions.syncSampled({ sample: sample(5, 100), instance: 'server-1' }),
      actions.disconnected('transport close'),
      actions.connected(),
      actions.syncSampled({ sample: sample(80, 2), instance: 'server-2' }),
    );
    expect(state).toMatchObject({ rttMs: 80, offsetMs: 2, instance: 'server-2' });
  });

  it('keeps the clock offset until the new connection has measured one', () => {
    const state = reduce(
      actions.syncSampled({ sample: sample(5, 100), instance: 'server-1' }),
      actions.connected(),
    );
    expect(state).toMatchObject({ offsetMs: 100, rttMs: null, instance: null });
  });

  it('is reconnecting after a dropped connection', () => {
    expect(reduce(actions.disconnected('transport close')).status).toBe('reconnecting');
  });

  it('is idle after the client disconnects on purpose', () => {
    expect(reduce(actions.disconnected('io client disconnect')).status).toBe('idle');
  });

  it('records a failure', () => {
    expect(reduce(actions.failed('PROTOCOL_MISMATCH'))).toMatchObject({
      status: 'error',
      lastError: 'PROTOCOL_MISMATCH',
    });
  });
});
