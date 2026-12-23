import { describe, expect, it } from 'vitest';
import { nicknameKey, normaliseNickname } from '../src/game/nickname.js';

const accepted = (raw: string) => {
  const result = normaliseNickname(raw);
  return result.ok ? result.nickname : result.code;
};

describe('normaliseNickname', () => {
  it.each([
    ['  Ana   B ', 'Ana B'],
    ['Ａｎａ', 'Ana'],
    ['अनिल', 'अनिल'],
    ['നന്‍മ', 'നന്‍മ'], // Malayalam needs the zero-width joiner
    ['🦊🦊', '🦊🦊'],
  ])('cleans up %j', (raw, nickname) => {
    expect(accepted(raw)).toBe(nickname);
  });

  it.each([
    'A',
    '',
    '   ',
    'x'.repeat(21),
    'A\u200b\u200b',
    'An\u0007a',
    '\u202eanA',
    '\u200d\u200d',
    '\u3164\u3164',
    '\u2800\u2800',
    '\uffa0\uffa0',
    '\u115f\u1160',
  ])('rejects %j', (raw) => expect(accepted(raw)).toBe('NICKNAME_REJECTED'));

  it.each(['sh1t', 'fuuuck', 'b1tch', 'Harshit fuck', 'bullshit', 'Dick'])('rejects %s', (raw) => {
    expect(accepted(raw)).toBe('NICKNAME_REJECTED');
  });

  it.each(
    'Harshit Harshita Dikshit Dikshita Akshit Rakshit Lakshit Nishit Ashit Shital Shithil Shitij Kshitij Dickson Hitesh Ankush Cummins Analisa Kunti Vicky Gandhi'.split(
      ' ',
    ),
  )('accepts the real name %s', (name) => expect(accepted(name)).toBe(name));
});

it('accepts emoji', () => {
  expect(normaliseNickname('Ana \u2764\ufe0f')).toMatchObject({ ok: true });
  expect(normaliseNickname('\ufe0f\ufe0f')).toMatchObject({ ok: false });
});

describe('nicknameKey', () => {
  it('is the same for names that look the same', () => {
    expect(nicknameKey('ANA')).toBe(nicknameKey('ana'));
    expect(nicknameKey('An\u200da')).toBe(nicknameKey('Ana'));
  });
});
