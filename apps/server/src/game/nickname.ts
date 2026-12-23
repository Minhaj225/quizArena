import { ErrorCode, GAME_LIMITS } from '@quizarena/shared';
import { englishDataset, englishRecommendedTransformers, RegExpMatcher } from 'obscenity';

/** Real names that the word list mistakes for something else. Lower case; add more as they turn up. */
const REAL_NAMES = [
  ...['harshit', 'dikshit', 'akshit', 'rakshit', 'lakshit', 'nishit', 'ashit', 'shital'],
  ...['shithil', 'shitij', 'dickson', 'dickens', 'cummins', 'analisa', 'fuke', 'semen'],
];

const words = englishDataset.build();
const matcher = new RegExpMatcher({
  ...words,
  whitelistedTerms: [...(words.whitelistedTerms ?? []), ...REAL_NAMES],
  ...englishRecommendedTransformers,
});

// Indian scripts and emoji need these two invisible characters; all others are refused.
const JOINERS = /[\u200c\u200d]/g;

/** Two nicknames with the same key count as the same. */
export const nicknameKey = (nickname: string): string =>
  nickname.replace(JOINERS, '').toLowerCase();

export function normaliseNickname(
  raw: string,
): { ok: true; nickname: string } | { ok: false; code: ErrorCode } {
  const nickname = raw.normalize('NFKC').trim().replace(/\s+/g, ' ');
  const visible = nickname.replace(JOINERS, '');
  const acceptable =
    [...visible].length >= GAME_LIMITS.nicknameMin &&
    [...nickname].length <= GAME_LIMITS.nicknameMax &&
    !/\p{C}/u.test(visible) &&
    !matcher.hasMatch(visible);
  return acceptable ? { ok: true, nickname } : { ok: false, code: ErrorCode.NICKNAME_REJECTED };
}
