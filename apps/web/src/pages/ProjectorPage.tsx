import type { HostSnapshot, PublicQuestion, Reveal } from '@quizarena/shared';
import { ANSWER_COLORS, AnswerShape } from '../components/AnswerShape';
import { Countdown } from '../game/Countdown';
import { DistributionBars } from '../game/DistributionBars';
import { FitText } from '../game/FitText';
import { formatCode } from '../game/format';
import { HostGame } from '../game/HostGame';
import { Leaderboard } from '../game/Leaderboard';
import { Podium } from '../game/Podium';
import { QrJoin } from '../game/QrJoin';
import { useCountdown } from '../game/useCountdown';

/** How long the answers stay before the leaderboard replaces them. */
const ANSWERS_MS = 8000;
/** More names than this do not fit on any screen. */
const MAX_NAMES = 80;

/** The big screen. It only shows things; the game is run from the control page. */
export function ProjectorPage() {
  return (
    <HostGame role="projector">
      {(snapshot) => (
        <main
          aria-label="Projector"
          // 32 px or more, so that it can be read from the back row. Only long questions get less.
          className="flex min-h-dvh flex-col bg-ink p-[3vw] text-[max(2rem,2vw)] leading-tight text-white"
        >
          <Screen snapshot={snapshot} />
        </main>
      )}
    </HostGame>
  );
}

function Screen({ snapshot }: { snapshot: HostSnapshot }) {
  const { phase, question, reveal, podium, title, qIndex } = snapshot;
  if (phase === 'LOBBY') return <Lobby snapshot={snapshot} />;
  if (phase === 'ENDED') {
    return (
      <div className="flex flex-1 flex-col justify-between gap-8">
        <h1 className="text-center text-[1.6em] font-extrabold wrap-anywhere">{title}</h1>
        <Podium players={podium ?? []} large />
      </div>
    );
  }
  if (!question) return null;
  if (phase === 'REVEAL' && reveal) {
    return <Revealed key={qIndex} snapshot={snapshot} question={question} reveal={reveal} />;
  }
  return <Asking key={qIndex} snapshot={snapshot} question={question} />;
}

function Lobby({ snapshot }: { snapshot: HostSnapshot }) {
  const { code, title, locked, players, playerCount } = snapshot;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-[4vw]">
        <div className="grid gap-[2vh]">
          <h1 className="font-bold wrap-anywhere">{title}</h1>
          {locked ? (
            <p className="text-[2.5em] font-extrabold">The room is locked</p>
          ) : (
            <p>
              Go to <strong className="font-extrabold">{window.location.host}</strong> and enter
            </p>
          )}
          <p className="text-[clamp(5rem,14vw,20rem)] leading-none font-extrabold tabular-nums">
            {formatCode(code)}
          </p>
        </div>
        <QrJoin code={code} className="h-auto w-[max(16rem,24vw)] rounded-lg" />
      </div>
      <div className="mt-[4vh] grid gap-[2vh]">
        <p className="font-bold">{playerCount === 1 ? '1 player' : `${playerCount} players`}</p>
        {/* Newest first, so that everyone sees their own name appear. */}
        <ul
          aria-label="Players"
          className="flex max-h-[32vh] flex-wrap gap-x-8 gap-y-2 overflow-hidden"
        >
          {players
            .slice(-MAX_NAMES)
            .reverse()
            .map(({ id, nickname, connected }) => (
              <li key={id} className={`font-semibold ${connected ? '' : 'opacity-60'}`}>
                {nickname}
              </li>
            ))}
        </ul>
      </div>
    </>
  );
}

function QuestionText({ text }: { text: string }) {
  const size = text.length <= 80 ? 'text-[2em]' : text.length <= 160 ? 'text-[1.5em]' : '';
  return <h1 className={`font-extrabold text-balance wrap-anywhere ${size}`}>{text}</h1>;
}

function Asking({ snapshot, question }: { snapshot: HostSnapshot; question: PublicQuestion }) {
  const getReady = useCountdown(question.startsAt);
  return (
    <FitText className="gap-[2vh]">
      <div className="flex items-center justify-between gap-8">
        <p>
          Question {question.qIndex + 1} of {question.total}
        </p>
        {getReady.done && (
          <p className="tabular-nums">
            {snapshot.answered} of {snapshot.expected} answered
          </p>
        )}
      </div>
      <div className="flex flex-1 items-center justify-between gap-[4vw]">
        <QuestionText text={question.text} />
        <div
          className={`grid size-[max(7rem,12vw)] shrink-0 place-content-center rounded-full ${
            getReady.done ? 'bg-white text-ink' : 'border-8 border-white'
          }`}
        >
          {getReady.done ? (
            <Countdown endsAt={question.endsAt} className="text-[2.5em]" />
          ) : (
            <span className="text-[2.5em] font-extrabold tabular-nums">{getReady.secondsLeft}</span>
          )}
        </div>
      </div>
      {getReady.done ? (
        <ul aria-label="Options" className="grid grid-cols-2 gap-[1.5vw]">
          {question.options.map(({ id, text }, index) => (
            <li
              key={id}
              className={`flex min-h-[17vh] items-center gap-6 rounded-lg px-6 py-3 font-bold ${ANSWER_COLORS[index]}`}
            >
              <AnswerShape index={index} className="size-[1.8em] shrink-0" />
              <span className="min-w-0 wrap-anywhere">{text}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[2em] font-extrabold">Get ready</p>
      )}
    </FitText>
  );
}

function Revealed(props: { snapshot: HostSnapshot; question: PublicQuestion; reveal: Reveal }) {
  const { snapshot, question, reveal } = props;
  const showLeaders = useCountdown(reveal.revealAt + ANSWERS_MS).done && snapshot.top.length > 0;
  if (showLeaders) {
    return (
      <div className="mx-auto grid w-full max-w-[75vw] flex-1 content-center gap-[1vh] text-[max(2rem,4vh)]">
        <h1 className="text-[1.4em] font-extrabold">Top {snapshot.top.length}</h1>
        <Leaderboard players={snapshot.top} className="divide-white/20" />
      </div>
    );
  }
  return (
    <FitText className="justify-between gap-[3vh]">
      <QuestionText text={question.text} />
      <DistributionBars options={question.options} reveal={reveal} />
    </FitText>
  );
}
