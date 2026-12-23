import argon2 from 'argon2';

// OWASP's argon2id baseline. 19 MiB per hash also suits the 450 MB container limit.
const OPTIONS = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, OPTIONS);
}

let dummyHash: Promise<string> | undefined;

/** Pass null for an unknown user: it takes as long as a wrong password, so timing reveals nothing. */
export async function verifyPassword(hash: string | null, password: string): Promise<boolean> {
  if (hash !== null) return argon2.verify(hash, password);
  dummyHash ??= hashPassword('no such user');
  await argon2.verify(await dummyHash, password);
  return false;
}
