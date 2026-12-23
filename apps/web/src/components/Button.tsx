import type { ComponentProps } from 'react';

const TONES = {
  primary: 'bg-ink text-white hover:bg-ink/90',
  secondary: 'border border-line bg-white hover:border-ink',
  danger: 'text-answer-1 hover:bg-answer-1/10',
};

/** Shared with links that look like buttons. */
export function buttonClass(tone: keyof typeof TONES = 'primary', className = ''): string {
  return `inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${TONES[tone]} ${className}`;
}

export function Button({
  tone,
  className,
  ...props
}: ComponentProps<'button'> & { tone?: keyof typeof TONES }) {
  return <button type="button" className={buttonClass(tone, className)} {...props} />;
}
