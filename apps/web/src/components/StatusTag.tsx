import type { QuizStatus } from '@quizarena/shared';

export function StatusTag({ status }: { status: QuizStatus }) {
  const published = status === 'published';
  return (
    <span
      className={`rounded px-2 py-0.5 text-sm font-semibold ${
        published ? 'bg-answer-2 text-white' : 'bg-line/60'
      }`}
    >
      {published ? 'Published' : 'Draft'}
    </span>
  );
}
