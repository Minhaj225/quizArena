import { describe, expect, it } from 'vitest';
import { check, type Dump } from '../src/check.js';
import type { Recording } from '../src/recording.js';
import { recording, START } from './fixture.js';

const POINTS: Record<string, [number, number]> = { p1: [900, 600], p2: [0, 700], p3: [0, 0] };

function dump(): Dump {
  const scores = { p1: 1500, p2: 700, p3: 0, p0: 0 };
  return {
    state: { phase: 'ENDED', qIndex: 1 },
    players: [
      ...Object.keys(scores).map((id) => ({ id, kicked: false })),
      { id: 'probe', kicked: true },
    ],
    answers: Object.entries(POINTS).flatMap(([playerId, points]) =>
      points.map((value, qIndex) => ({
        ...{ qIndex, playerId, responseMs: 4000, points: value },
        receivedAt: (START[qIndex] as number) + 4000,
      })),
    ),
    board: Object.entries(scores).map(([id, score]) => ({ id, score })),
  };
}

/** Changes one thing in a clean game. */
function after(change: (run: Recording, stored: Dump) => void): string[] {
  const [run, stored] = [recording(), dump()];
  change(run, stored);
  return check(run, stored);
}

const receivedAt = (stored: Dump, at: number) => {
  const answer = stored.answers[0]!;
  answer.receivedAt = at;
  answer.responseMs = at - (START[0] as number);
};

describe('check', () => {
  it('passes a clean game', () => {
    expect(check(recording(), dump())).toEqual([]);
  });

  it('allows an answer at the very end, and none 1 ms later', () => {
    const endsAt = (START[0] as number) + 10_000;
    expect(after((_run, stored) => receivedAt(stored, endsAt))).toEqual([]);
    expect(after((_run, stored) => receivedAt(stored, endsAt + 1))).toEqual([
      'Question 1, p1: stored 1 ms after the end',
    ]);
  });

  it('finds an answer from after an early reveal', () => {
    const early = (START[0] as number) + 3990;
    expect(after((run) => (run.questions[0]!.revealAt = early))).toContain(
      'Question 1, p1: stored 10 ms after the reveal',
    );
  });

  it.each<[string, (run: Recording, stored: Dump) => void, RegExp]>([
    ['a game that has not ended', (_r, s) => (s.state.phase = 'REVEAL'), /not ended.*REVEAL/],
    [
      'a recording of other question times',
      (_r, s) => (s.answers[0]!.responseMs -= 7),
      /Question 1, p1: .*start.* differ/,
    ],
    [
      'a score that is not the sum of the answers',
      (_r, s) => (s.answers[0]!.points = 899),
      /^p1: .*add up to 1499, but Redis has 1500, the phone showed 1500, MongoDB has 1500$/,
    ],
    [
      'an accepted answer that is not stored',
      (_r, s) => s.answers.splice(5, 1),
      /Question 2, p3: accepted, but not stored/,
    ],
    [
      'a stored answer that was refused',
      (r) => (r.players[2]!.answers[1]!.code = 'WINDOW_CLOSED'),
      /Question 2, p3: stored, but the player was told WINDOW_CLOSED/,
    ],
    [
      'another score on the phone',
      (r) => (r.players[1]!.finalScore = 0),
      /^p2: .*add up to 700, but the phone showed 0$/,
    ],
    [
      'another score in MongoDB',
      (r) => (r.saved[1]!.score = 1),
      /^p2: .*add up to 700, but MongoDB has 1$/,
    ],
    [
      'a player missing in MongoDB',
      (r) => r.saved.splice(1, 1),
      /^p2: .*add up to 700, but MongoDB has nothing$/,
    ],
    [
      'another score on the leaderboard',
      (_r, s) => (s.board[1]!.score = 5),
      /^p2: .*add up to 700, but Redis has 5$/,
    ],
    ['a lost player', (_r, s) => s.players.splice(1, 1), /^p2: not among the players in Redis$/],
    [
      'a stored answer that was never sent',
      (r) => r.players[2]!.answers.pop(),
      /Question 2, p3: stored, but the player never sent one/,
    ],
    [
      'a player nobody knows',
      (_r, s) => s.players.push({ id: 'p9', kicked: false }),
      /^p9: in Redis, but not in this run$/,
    ],
    [
      'an accepted latecomer',
      (_r, s) =>
        s.answers.push({
          ...s.answers[0]!,
          playerId: 'p0',
          points: 0,
          receivedAt: START[0]! + 4000,
        }),
      /Question 1, p0: stored, but the player was told WINDOW_CLOSED/,
    ],
  ])('finds %s', (_name, change, message) => {
    expect(after(change)).toEqual([expect.stringMatching(message)]);
  });

  it('does not blame the server for an answer whose ack was lost', () => {
    const lost = (run: Recording) =>
      Object.assign(run.players[2]!.answers[1]!, { code: 'TIMEOUT', ackMs: null });
    expect(after(lost)).toEqual([]);
  });

  it('never passes a game without answers', () => {
    expect(after((_run, stored) => (stored.answers = []))[0]).toMatch(/nothing to check/i);
    const run = { ...recording(), players: [] };
    expect(check(run, dump())[0]).toMatch(/nothing to check/i);
  });
});
