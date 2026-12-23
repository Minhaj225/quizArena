import { describe, expect, it } from 'vitest';
import { formatPercent, formatSeconds, resultsFileName, shareOf } from '../src/index.js';

describe('shareOf', () => {
  it('divides, and has no answer without a whole', () => {
    expect(shareOf(2, 3)).toBeCloseTo(0.6667, 4);
    expect(shareOf(0, 5)).toBe(0);
    expect(shareOf(0, 0)).toBeNull();
  });
});

describe('formatPercent', () => {
  it.each([
    [0.666, '67%'],
    [1, '100%'],
    [0, '0%'],
    [null, '–'],
  ])('%s → %s', (share, text) => expect(formatPercent(share)).toBe(text));

  it('says 100% and 0% only when that is literally true', () => {
    expect(formatPercent(0.996)).toBe('99%');
    expect(formatPercent(0.004)).toBe('1%');
  });
});

describe('formatSeconds', () => {
  it.each([
    [4240, '4.2 s'],
    [0, '0.0 s'],
    [null, '–'],
  ])('%s → %s', (ms, text) => expect(formatSeconds(ms)).toBe(text));
});

it('names the file after the game code and the day it ended', () => {
  expect(resultsFileName('123456', '2026-12-27T18:30:00.000Z')).toBe(
    'quizarena-123456-2026-12-27.csv',
  );
});
