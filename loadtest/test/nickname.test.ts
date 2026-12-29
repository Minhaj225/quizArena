import { expect, it } from 'vitest';
import { normaliseNickname } from '../../apps/server/src/game/nickname.js';
import { MAX_PLAYERS } from '../src/metrics.js';
import { nicknameOf } from '../src/nickname.js';

it('gives every player a name of their own that the bad-word filter accepts', () => {
  const names = Array.from({ length: MAX_PLAYERS }, (_, n) => nicknameOf(n));
  expect(names.filter((name) => !normaliseNickname(name).ok)).toEqual([]);
  expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(MAX_PLAYERS);
});
