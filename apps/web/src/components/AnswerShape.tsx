const SHAPES = [
  <path key="triangle" d="M12 2.5 23 21.5H1Z" />,
  <circle key="circle" cx="12" cy="12" r="10.5" />,
  <rect key="square" x="2" y="2" width="20" height="20" />,
  <path key="star" d="m12 1 3.2 7.2 7.8.8-5.9 5.2 1.7 7.7L12 17.9l-6.8 4 1.7-7.7L1 9l7.8-.8Z" />,
];

/** Answers are told apart by shape as well as colour. Indexed by the option's position. */
export const ANSWER_COLORS = ['bg-answer-1', 'bg-answer-2', 'bg-answer-3', 'bg-answer-4'];

export function AnswerShape({ index, className }: { index: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      {SHAPES[index]}
    </svg>
  );
}
