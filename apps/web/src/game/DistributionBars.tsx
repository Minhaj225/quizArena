import type { PublicQuestion, Reveal } from '@quizarena/shared';
import { ANSWER_COLORS, AnswerShape } from '../components/AnswerShape';

/** How many players chose each option. The right ones have a tick, the others fade. */
export function DistributionBars(props: { options: PublicQuestion['options']; reveal: Reveal }) {
  const { correctOptionIds, distribution } = props.reveal;
  const most = Math.max(1, ...Object.values(distribution));
  return (
    <ul aria-label="Answers" className="grid gap-[1.5vh]">
      {props.options.map(({ id, text }, index) => {
        const count = distribution[id] ?? 0;
        const right = correctOptionIds.includes(id);
        return (
          <li
            key={id}
            className={`relative flex min-h-[10vh] items-center gap-6 overflow-hidden rounded-lg bg-white/10 px-6 py-2 ${
              right ? 'ring-4 ring-white' : ''
            }`}
          >
            <span
              className={`absolute inset-y-0 left-0 ${ANSWER_COLORS[index]} ${right ? '' : 'opacity-50'}`}
              style={{ width: `${(count / most) * 100}%` }}
            />
            <AnswerShape index={index} className="relative size-12 shrink-0" />
            <span className="relative min-w-0 flex-1 font-bold wrap-anywhere">{text}</span>
            {right && (
              <svg
                role="img"
                aria-label="Right answer"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={4}
                className="relative size-14 shrink-0"
              >
                <path d="m3 13 6 6L21 5" />
              </svg>
            )}
            <span className="relative text-[1.4em] font-extrabold tabular-nums">{count}</span>
          </li>
        );
      })}
    </ul>
  );
}
