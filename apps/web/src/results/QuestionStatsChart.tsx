import { formatPercent, formatSeconds, type GameResultsDto } from '@quizarena/shared';
import { AnswerShape } from '../components/AnswerShape';

const ANSWER_TEXT = ['text-answer-1', 'text-answer-2', 'text-answer-3', 'text-answer-4'];

/** Decoration for screen readers: the number always stands next to it. */
function Bar({ share, className }: { share: number; className: string }) {
  return (
    <svg aria-hidden="true" className={`h-3 w-full ${className}`}>
      <rect width="100%" height="100%" rx="4" className="fill-line/50" />
      {share > 0 && (
        <>
          <rect width={`${share * 100}%`} height="100%" rx="4" fill="currentColor" />
          {/* Square where the bar starts, round where it ends. */}
          <rect width="4" height="100%" fill="currentColor" />
        </>
      )}
    </svg>
  );
}

/** How many players got each question right, and on request what they chose. */
export function QuestionStatsChart({ questions }: { questions: GameResultsDto['questions'] }) {
  return (
    <ol aria-label="Questions" className="divide-y divide-line border-y border-line">
      {questions.map((q) => (
        <li key={q.qIndex} className="grid gap-2 py-4">
          <div className="flex gap-3">
            <span className="font-extrabold tabular-nums">{q.qIndex + 1}</span>
            <span className="min-w-0 flex-1 font-semibold wrap-anywhere">{q.question.text}</span>
            <span className="text-lg leading-6 font-extrabold tabular-nums">
              {formatPercent(q.accuracy)}
            </span>
          </div>
          <Bar share={q.accuracy ?? 0} className="text-answer-2" />
          <details>
            <summary className="min-h-11 cursor-pointer content-center justify-self-start text-ink-soft hover:text-ink">
              Show answers
            </summary>
            <Answers stats={q} />
          </details>
        </li>
      ))}
    </ol>
  );
}

function Answers({ stats }: { stats: GameResultsDto['questions'][number] }) {
  const { question, distribution, answered, correct, eligible, avgResponseMs } = stats;
  return (
    <div className="grid gap-3 pb-2">
      <p>
        {`${correct} of ${eligible} right, ${answered} answered, ${formatSeconds(avgResponseMs)} on average`}
      </p>
      <ul className="grid gap-3">
        {question.options.map(({ id, text }, index) => {
          const count = distribution[id] ?? 0;
          return (
            <li key={id} className="grid gap-1">
              <div className="flex items-center gap-2">
                <AnswerShape index={index} className={`size-5 shrink-0 ${ANSWER_TEXT[index]}`} />
                <span className="min-w-0 wrap-anywhere">{text}</span>
                {question.correctOptionIds.includes(id) && (
                  <svg
                    role="img"
                    aria-label="Right answer"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={4}
                    className="size-5 shrink-0"
                  >
                    <path d="m3 13 6 6L21 5" />
                  </svg>
                )}
                <span className="ml-auto font-bold tabular-nums">{count}</span>
              </div>
              <Bar
                share={answered ? count / answered : 0}
                className={ANSWER_TEXT[index] ?? 'text-ink'}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
