import { z } from 'zod';

const email = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address').max(254));

export const RegisterSchema = z.object({
  email,
  // The upper bound keeps password hashing cheap for hostile input.
  password: z.string().min(8, 'Use at least 8 characters').max(128, 'Use at most 128 characters'),
  name: z.string().trim().min(1, 'Enter your name').max(60, 'Use at most 60 characters'),
});
export type RegisterBody = z.infer<typeof RegisterSchema>;

export const LoginSchema = z.object({
  email,
  password: z.string().min(1, 'Enter your password').max(128, 'Use at most 128 characters'),
});
export type LoginBody = z.infer<typeof LoginSchema>;

export type UserDto = { id: string; email: string; name: string };
