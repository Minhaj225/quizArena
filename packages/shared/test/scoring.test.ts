import { describe, expect, it } from 'vitest';
import { computeScore, leaderboardScore, pointsOf } from '../src/index.js';

const answer = (over: Partial<Parameters<typeof computeScore>[0]> = {}) =>
  computeScore({
    points: 1000,
    correct: true,
    responseMs: 0,
    timeLimitMs: 20_000,
    streak: 0,
    ...over,
  });

describe('computeScore', () => {
  it.each([
    ['an instant answer', {}, { points: 1000, streak: 1 }],
    ['an answer at half time', { responseMs: 10_000 }, { points: 750, streak: 1 }],
    ['an answer at the buzzer', { responseMs: 20_000 }, { points: 500, streak: 1 }],
    ['a wrong answer', { correct: false, streak: 4 }, { points: 0, streak: 0 }],
    ['the 4th correct answer in a row', { streak: 3 }, { points: 1300, streak: 4 }],
    ['a long streak, capped at +50%', { streak: 9 }, { points: 1500, streak: 10 }],
    ['a question without points', { points: 0, streak: 2 }, { points: 0, streak: 3 }],
  ])('scores %s', (_name, input, expected) => {
    expect(answer(input)).toEqual(expected);
  });
});

describe('leaderboardScore', () => {
  it('ranks by points first, then by less time', () => {
    expect(leaderboardScore(501, 900_000)).toBeGreaterThan(leaderboardScore(500, 0));
    expect(leaderboardScore(500, 1000)).toBeGreaterThan(leaderboardScore(500, 1001));
  });

  it('stays an exact integer at the highest possible score', () => {
    expect(Number.isSafeInteger(leaderboardScore(150_000, 0))).toBe(true);
    expect(leaderboardScore(150_000, 0) - leaderboardScore(150_000, 1)).toBe(1);
  });

  it('gives the points back', () => {
    for (const ms of [0, 1, 999_999_999, 5_000_000_000]) {
      expect(pointsOf(leaderboardScore(1234, ms))).toBe(1234);
    }
  });
});
