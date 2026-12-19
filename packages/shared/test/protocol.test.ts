import { describe, expect, it } from 'vitest';
import { HandshakeAuthSchema, TimeSyncRequestSchema } from '../src/index.js';

describe('TimeSyncRequestSchema', () => {
  it('accepts a finite t0', () => {
    expect(TimeSyncRequestSchema.safeParse({ t0: 123 }).success).toBe(true);
  });

  it.each([{ t0: 'x' }, {}, { t0: Infinity }, 'x'])('rejects %j', (payload) => {
    expect(TimeSyncRequestSchema.safeParse(payload).success).toBe(false);
  });
});

describe('HandshakeAuthSchema', () => {
  it('requires a protocol version', () => {
    expect(HandshakeAuthSchema.safeParse({ v: 1 }).success).toBe(true);
    expect(HandshakeAuthSchema.safeParse({}).success).toBe(false);
  });
});
