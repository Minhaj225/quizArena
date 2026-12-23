import { Link } from 'react-router';
import { ANSWER_COLORS, AnswerShape } from '../components/AnswerShape';
import { buttonClass } from '../components/Button';
import { CodeForm } from '../game/CodeForm';

export function LandingPage() {
  return (
    <main className="grid min-h-dvh md:grid-cols-2">
      <div className="flex flex-col justify-center gap-6 p-6 md:p-12">
        <p className="text-lg font-extrabold">QuizArena</p>
        <h1 className="max-w-md text-4xl leading-tight font-extrabold lg:text-5xl">
          Run a live quiz that everyone plays on their phone
        </h1>
        <p className="max-w-md text-lg text-ink-soft">
          Write the questions, put them on the big screen, and watch the scores move after every
          answer.
        </p>
        <CodeForm />
        <p className="flex flex-wrap items-center gap-3 text-ink-soft">
          Running the quiz yourself?
          <Link to="/dashboard" className={buttonClass('secondary', 'text-ink')}>
            Host a quiz
          </Link>
        </p>
      </div>
      <div aria-hidden="true" className="grid min-h-72 grid-cols-2 gap-2 p-2">
        {ANSWER_COLORS.map((color, index) => (
          <div key={color} className={`grid place-items-center text-white ${color}`}>
            <AnswerShape index={index} className="w-1/3 max-w-28" />
          </div>
        ))}
      </div>
    </main>
  );
}
