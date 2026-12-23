import type { PlayerSnapshot } from '@quizarena/shared';
import { useEffect, type ReactNode } from 'react';
import { AnswerShape } from '../components/AnswerShape';
import { useAppDispatch, useAppSelector } from '../store';
import { AnswerGrid } from './AnswerGrid';
import { Countdown } from './Countdown';
import { formatNumber } from './format';
import { submitAnswer } from './gameThunks';
import { AfterPodium, Podium } from './Podium';
import { useCountdown } from './useCountdown';

const LATE = 'Wait for the next question';

/** What a player sees once they are in the game. */
export function PlayerGame({ snapshot }: { snapshot: PlayerSnapshot }) {
  const { me, phase, question } = snapshot;
  return (
    <main className="flex min-h-dvh flex-col">
      <header className="flex items-center gap-4 border-b border-line bg-white px-4 py-2 font-bold">
        <span className="min-w-0 flex-1 truncate">{me.nickname}</span>
        <span className="tabular-nums" aria-label="Your score">
          {formatNumber(me.score)}
        </span>
      </header>
      {/* Always here, because an element that appears together with its text is often not read. */}
      <p role="status" data-testid="game-announcement" className="sr-only">
        {announcement(snapshot)}
      </p>
      {phase === 'LOBBY' && <Lobby snapshot={snapshot} />}
      {phase === 'QUESTION' &&
        question &&
        (me.canAnswer ? (
          <Question key={question.qIndex} snapshot={snapshot} question={question} />
        ) : (
          <Message title={LATE}>You joined during a question. You can answer the next one.</Message>
        ))}
      {phase === 'REVEAL' && <Result key={snapshot.qIndex} snapshot={snapshot} />}
      {phase === 'ENDED' && <GameOver snapshot={snapshot} />}
    </main>
  );
}

const verdictOf = ({ result, answer }: PlayerSnapshot['me']) =>
  result?.correct ? 'Correct' : answer ? 'Wrong' : 'No answer';

const rightAnswer = ({ question, reveal }: PlayerSnapshot) =>
  (question?.options ?? [])
    .filter(({ id }) => reveal?.correctOptionIds.includes(id))
    .map(({ text }) => text)
    .join(', ');

/** For screen readers: what has just changed on the screen. */
function announcement(snapshot: PlayerSnapshot): string {
  const { phase, me, question, playerCount } = snapshot;
  const rank = `Rank ${me.rank} of ${playerCount}.`;
  if (phase === 'QUESTION' && question && me.canAnswer) {
    return `Question ${question.qIndex + 1} of ${question.total}: ${question.text}`;
  }
  if (phase === 'REVEAL' && me.result) {
    const { correct, points } = me.result;
    if (correct) return `Correct, ${formatNumber(points)} points. ${rank}`;
    return `${verdictOf(me)}. Right answer: ${rightAnswer(snapshot)}. ${rank}`;
  }
  return phase === 'ENDED' ? `The game is over. ${rank}` : '';
}

function Message({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="grid flex-1 place-content-center justify-items-center gap-3 p-6 text-center">
      <h1 className="text-3xl font-extrabold">{title}</h1>
      {children && <div className="text-lg text-ink-soft">{children}</div>}
    </div>
  );
}

function Lobby({ snapshot }: { snapshot: PlayerSnapshot }) {
  return (
    <Message title="You're in">
      <p>{snapshot.hostConnected ? 'The game starts soon.' : 'Waiting for the host…'}</p>
      <p>Keep this page open and look at the big screen.</p>
      <div className="mt-8 flex justify-center gap-4">
        {['text-answer-1', 'text-answer-2', 'text-answer-3', 'text-answer-4'].map((color, i) => (
          <AnswerShape key={color} index={i} className={`size-10 ${color}`} />
        ))}
      </div>
    </Message>
  );
}

function Question(props: {
  snapshot: PlayerSnapshot;
  question: NonNullable<PlayerSnapshot['question']>;
}) {
  const { snapshot, question } = props;
  const dispatch = useAppDispatch();
  const online = useAppSelector((state) => state.connection.status === 'connected');
  const { pendingAnswer, answerError } = useAppSelector((state) => state.game);
  const getReady = useCountdown(question.startsAt);
  const timeIsUp = useCountdown(question.endsAt).done;
  const { answer } = snapshot.me;

  let status = question.type === 'multi' ? 'Pick every right answer' : 'Pick one answer';
  if (answer) status = 'Answer locked in — waiting for others';
  else if (timeIsUp) status = "Time's up";
  else if (pendingAnswer) status = 'Sending…';

  return (
    <div className="flex flex-1 flex-col gap-3 p-3">
      <div className="flex items-center gap-4">
        <p className="flex-1 text-ink-soft">
          Question {question.qIndex + 1} of {question.total}
        </p>
        {getReady.done && <Countdown endsAt={question.endsAt} className="text-3xl" />}
      </div>
      <h1 className="text-xl leading-snug font-bold wrap-anywhere">{question.text}</h1>
      {getReady.done ? (
        <>
          <AnswerGrid
            question={question}
            answer={answer ?? pendingAnswer}
            disabled={!online || timeIsUp}
            onAnswer={(optionIds) => void dispatch(submitAnswer(optionIds))}
          />
          {answerError && !timeIsUp ? (
            <p role="alert" className="text-center font-semibold text-answer-1">
              {answerError}
            </p>
          ) : (
            <p role="status" className="text-center font-semibold">
              {status}
            </p>
          )}
        </>
      ) : (
        <p className="grid flex-1 place-content-center text-center">
          <span className="text-lg text-ink-soft">Get ready</span>
          <span className="text-8xl font-extrabold tabular-nums">{getReady.secondsLeft}</span>
        </p>
      )}
    </div>
  );
}

function Result({ snapshot }: { snapshot: PlayerSnapshot }) {
  const { me, hostConnected, playerCount } = snapshot;
  const { result } = me;
  const correct = result?.correct;

  useEffect(() => {
    if (correct === undefined) return;
    // Missing on iPhones, whatever the types say.
    (navigator as Partial<Navigator>).vibrate?.(correct ? 80 : [60, 60, 60]);
  }, [correct]);

  const waiting = !hostConnected && (
    <p className="p-4 text-center font-semibold">Waiting for the host…</p>
  );
  if (!result) {
    return (
      <>
        <Message title={me.canAnswer ? "Time's up" : LATE} />
        {waiting}
      </>
    );
  }
  const right = rightAnswer(snapshot);
  return (
    <>
      <div
        className={`grid flex-1 place-content-center justify-items-center gap-3 p-6 text-center text-white ${
          correct ? 'bg-answer-2' : 'bg-ink'
        }`}
      >
        <h1 className="text-4xl font-extrabold">{verdictOf(me)}</h1>
        {correct ? (
          <p className="text-7xl font-extrabold tabular-nums">+{formatNumber(result.points)}</p>
        ) : (
          right && <p className="text-xl wrap-anywhere">{`Right answer: ${right}`}</p>
        )}
        {result.streak > 1 && <p className="text-xl">{result.streak} in a row</p>}
        <p className="text-xl">
          Rank {me.rank} of {playerCount}
        </p>
      </div>
      {waiting}
    </>
  );
}

function GameOver({ snapshot }: { snapshot: PlayerSnapshot }) {
  const { me, podium, playerCount, title } = snapshot;
  return (
    <div className="flex flex-1 flex-col justify-center gap-8 p-4">
      <h1 className="text-center text-2xl font-extrabold wrap-anywhere">{title}</h1>
      <Podium players={podium ?? []} />
      <AfterPodium places={podium?.length ?? 0}>
        <span className="block text-3xl font-extrabold">
          Rank {me.rank} of {playerCount}
        </span>
        <span className="block text-xl">{formatNumber(me.score)} points</span>
      </AfterPodium>
    </div>
  );
}
