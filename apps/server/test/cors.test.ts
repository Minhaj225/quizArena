import { describe, expect, it } from 'vitest';
import { parseOrigins } from '../src/http/cors.js';

describe('parseOrigins', () => {
  it('strips a trailing slash', () => {
    expect(parseOrigins('https://a.vercel.app/')).toEqual(['https://a.vercel.app']);
  });

  it('splits a comma-separated list and trims each entry', () => {
    expect(parseOrigins(' http://localhost:5173 , https://x.sslip.io ')).toEqual([
      'http://localhost:5173',
      'https://x.sslip.io',
    ]);
  });

  it('returns an empty list for an empty string', () => {
    expect(parseOrigins('')).toEqual([]);
  });
});
