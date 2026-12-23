import { describe, expect, it } from 'vitest';
import { clientIp } from '../src/socket/clientIp.js';

const from = (forwarded?: string) => ({
  address: '172.18.0.5',
  headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded },
});

describe('clientIp', () => {
  it('is the address that the trusted proxy saw', () => {
    expect(clientIp(from('203.0.113.7'), 1)).toBe('203.0.113.7');
  });

  it('ignores what a client writes into the header itself', () => {
    expect(clientIp(from('1.1.1.1, 203.0.113.7'), 1)).toBe('203.0.113.7');
    expect(clientIp(from('1.1.1.1'), 0)).toBe('172.18.0.5');
  });

  it('copes with a missing or short header', () => {
    expect(clientIp(from(), 1)).toBe('172.18.0.5');
    expect(clientIp(from('203.0.113.7'), 3)).toBe('203.0.113.7');
  });
});
