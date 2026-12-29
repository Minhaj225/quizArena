import { describe, expect, it } from 'vitest';
import { formatSummary, notes, percentile, problems, summarise } from '../src/metrics.js';
import { recording } from './fixture.js';

describe('percentile', () => {
  const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
  it.each([
    [50, 50],
    [95, 95],
    [99, 99],
    [100, 100],
  ])('p%i of 1…100 is %i, a value that was measured', (p, expected) => {
    expect(percentile(hundred, p)).toBe(expected);
  });
  it('is the only value when there is one, and null when there is none', () => {
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 95)).toBeNull();
  });
});

describe('summarise', () => {
  it('gives the three metrics of a run', () => {
    expect(summarise(recording())).toMatchObject({
      players: { requested: 3, joined: 3, finished: 3, disconnects: 0 },
      ackMs: { n: 6, p50: 15, p95: 30, p99: 30, max: 30 },
      fanOutMs: { n: 6, p50: 30, p95: 60, p99: 60, max: 60 },
      skewMs: { perQuestion: [4, 9], median: 4, max: 9 },
      answers: { OK: 6 },
      latecomer: { WINDOW_CLOSED: 2 },
    });
  });

  it('corrects the fan-out for a clock that is wrong, and leaves the skew to one clock', () => {
    const run = recording();
    for (const player of run.players) {
      player.offsetMs += 500;
      for (const seen of [...player.shows, ...player.leaderboards]) seen.at -= 500;
    }
    expect(summarise(run)).toMatchObject({
      fanOutMs: { p50: 30, p95: 60 },
      skewMs: { perQuestion: [4, 9] },
    });
  });

  it('counts only accepted answers in the ack latency', () => {
    const run = recording();
    Object.assign(run.players[0]!.answers[1]!, { ackMs: 9999, code: 'WINDOW_CLOSED' });
    expect(summarise(run)).toMatchObject({
      ackMs: { n: 5, max: 25 },
      answers: { OK: 5, WINDOW_CLOSED: 1 },
    });
  });

  it('never prints NaN, also when nobody got in', () => {
    const run = { ...recording(), players: [] };
    expect(formatSummary(summarise(run))).not.toMatch(/NaN|undefined|null/);
  });
});

describe('problems', () => {
  it('has nothing to say about a clean run', () => {
    expect(problems(recording())).toEqual([]);
  });

  it('names players who did not get in', () => {
    const run = recording();
    Object.assign(run.players[2]!, { playerId: null, joinError: 'RATE_LIMITED', ended: false });
    expect(problems(run)).toContainEqual(expect.stringMatching(/2 of 3 .*RATE_LIMITED/));
    expect(problems({ ...run, players: run.players.slice(0, 2) })[0]).toMatch(/2 of 3/);
  });

  it('names players who did not reach the end', () => {
    const run = recording();
    run.players[1]!.ended = false;
    expect(problems(run)).toEqual([expect.stringMatching(/1 player.* end/)]);
  });

  it('misses a question that a player never got, unless the connection was down', () => {
    const run = recording();
    run.players[1]!.shows.pop();
    expect(problems(run)).toEqual([expect.stringMatching(/question 2 .*1 player/i)]);
    run.players[1]!.disconnects = 1;
    expect(problems(run)).toEqual([]);
  });

  it('reports refused answers, unless the connection was down', () => {
    const run = recording();
    const answer = run.players[0]!.answers[1]!;
    answer.code = 'WINDOW_CLOSED';
    expect(problems(run)).toEqual([expect.stringMatching(/WINDOW_CLOSED/)]);
    answer.interrupted = true;
    expect(problems(run)).toEqual([]);
    answer.code = 'NOT_SENT';
    expect(problems(run)).toEqual([]);
    answer.interrupted = false;
    expect(problems(run)).toEqual([expect.stringMatching(/NOT_SENT/)]);
    answer.code = 'TIMEOUT';
    answer.interrupted = true;
    expect(problems(run)).toEqual([expect.stringMatching(/TIMEOUT/)]);
  });

  it('misses a leaderboard and an answer, unless the connection was down', () => {
    const run = recording();
    run.players[1]!.leaderboards.pop();
    expect(problems(run)).toEqual([expect.stringMatching(/leaderboard .*question 2 .*1 player/i)]);
    run.players[0]!.answers.shift();
    expect(problems(run)).toContainEqual(expect.stringMatching(/1 player.* answer.*question 1/i));
    run.players[0]!.disconnects = 1;
    run.players[1]!.disconnects = 1;
    expect(problems(run)).toEqual([]);
  });

  it('reports an accepted latecomer, and one that did not try every question', () => {
    const run = recording();
    run.latecomer.answers[0]!.code = 'OK';
    expect(problems(run)).toEqual([expect.stringMatching(/late answer/i)]);
    run.latecomer.answers.shift();
    expect(problems(run)).toEqual([expect.stringMatching(/latecomer/i)]);
  });
});

describe('notes', () => {
  it('has nothing to add to a complete run', () => {
    expect(notes(recording())).toEqual([]);
  });

  it('says what the numbers leave out because connections dropped', () => {
    const run = recording();
    const player = run.players[1]!;
    player.disconnects = 1;
    player.answers.pop();
    expect(notes(run)).toEqual(['5 of 6 answers counted. The latencies leave out the others']);
    player.leaderboards.pop();
    expect(notes(run)).toContain('5 of 6 leaderboards arrived. The fan-out leaves out the others');
  });

  it('counts the answers that a lost connection interrupted', () => {
    const run = recording();
    run.players[0]!.answers[0]!.interrupted = true;
    expect(summarise(run)).toMatchObject({ interruptedAnswers: 1 });
  });
});
