/** Letters for the digits 0 to 9. The bad-word filter of the server reads "455" as a word. */
const LETTERS = 'BDGHKLMNRT';

export const nicknameOf = (n: number): string =>
  `Player ${[...String(n)].map((digit) => LETTERS[Number(digit)]).join('')}`;
