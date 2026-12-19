import { describe, expect, it } from 'vitest';
import { bestOffset, sampleOffset, type ClockSample } from '../src/index.js';

const sample = (rtt: number, offset: number): ClockSample => ({
  t0: 1000,
  serverNow: 1000 + rtt / 2 + offset,
  t1: 1000 + rtt,
});

describe('sampleOffset', () => {
  it('assumes the server read its clock halfway through the round trip', () => {
    expect(sampleOffset({ t0: 1000, serverNow: 5050, t1: 1100 })).toEqual({
      rttMs: 100,
      offsetMs: 4000,
    });
  });
});

describe('bestOffset', () => {
  it('uses the sample with the lowest round-trip time', () => {
    expect(bestOffset([sample(300, 7), sample(40, 11), sample(120, 13)])).toEqual({
      rttMs: 40,
      offsetMs: 11,
    });
  });

  it('returns null without samples', () => {
    expect(bestOffset([])).toBeNull();
  });
});
