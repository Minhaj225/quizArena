import { describe, expect, it } from 'vitest';
import { LoginSchema, RegisterSchema } from '../src/index.js';

const valid = { email: 'ana@example.com', password: 'password', name: 'Ana' };

describe('RegisterSchema', () => {
  it('trims and lower-cases the email', () => {
    const parsed = RegisterSchema.parse({ ...valid, email: '  Ana@Example.COM ' });
    expect(parsed.email).toBe('ana@example.com');
  });

  it.each([
    [7, false],
    [8, true],
    [128, true],
    [129, false],
  ])('password of %i characters: %s', (length, ok) => {
    const result = RegisterSchema.safeParse({ ...valid, password: 'x'.repeat(length) });
    expect(result.success).toBe(ok);
  });

  it('rejects a blank name and an invalid email', () => {
    expect(RegisterSchema.safeParse({ ...valid, name: '   ' }).success).toBe(false);
    expect(RegisterSchema.safeParse({ ...valid, email: 'ana' }).success).toBe(false);
  });
});

describe('LoginSchema', () => {
  it('normalises the email and does not apply the registration password minimum', () => {
    expect(LoginSchema.parse({ email: ' ANA@example.com', password: 'x' })).toEqual({
      email: 'ana@example.com',
      password: 'x',
    });
  });
});
