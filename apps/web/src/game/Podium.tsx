import type { RankedPlayer } from '@quizarena/shared';
import { domAnimation, LazyMotion } from 'motion/react';
import * as m from 'motion/react-m';
import { useState, type ReactNode } from 'react';
import { formatNumber } from './format';

// The winner stands in the middle, but is read first.
const PLACES = [
  { order: 'order-2', step: 'bg-answer-3', small: 'min-h-44', large: 'min-h-[56vh]' },
  { order: 'order-1', step: 'bg-answer-2', small: 'min-h-32', large: 'min-h-[42vh]' },
  { order: 'order-3', step: 'bg-answer-4', small: 'min-h-24', large: 'min-h-[32vh]' },
];

/** Seconds from one place to the next. Three places take about 2.5 seconds. */
const NEXT_PLACE = 0.8;
const RISE = 0.5;
const NAME_AFTER = 0.4;
const FADE = 0.3;

/** Asked once, so that a change in between does not restart anything. */
const useWantsMotion = () =>
  useState(() => {
    // Missing in old browsers, whatever the types say.
    const { matchMedia } = window as Partial<Window>;
    return !matchMedia?.call(window, '(prefers-reduced-motion: reduce)').matches;
  })[0];

/** Invisible for `delay` seconds, but there for screen readers all the time. */
function FadeIn(props: { delay: number; className?: string; children: ReactNode }) {
  const { delay, className = '', children } = props;
  return (
    <m.span
      className={className}
      initial={useWantsMotion() && { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ delay, duration: FADE }}
    >
      {children}
    </m.span>
  );
}

/** The best three. The last place rises first, to keep the winner for the end. */
export function Podium({ players, large = false }: { players: RankedPlayer[]; large?: boolean }) {
  const moving = useWantsMotion();
  return (
    <LazyMotion features={domAnimation} strict>
      <ol
        aria-label="Podium"
        className={`mx-auto flex w-full items-end justify-center gap-2 ${large ? 'max-w-[75vw] text-[1.4em]' : 'max-w-lg'}`}
      >
        {players.map(({ rank, nickname, score }, index) => {
          const delay = (players.length - 1 - index) * NEXT_PLACE;
          return (
            <li
              key={index}
              className={`grid min-w-0 flex-1 gap-2 text-center ${PLACES[index]?.order}`}
            >
              <FadeIn delay={delay + NAME_AFTER} className="font-bold wrap-anywhere">
                {nickname}
              </FadeIn>
              <span className="grid overflow-hidden rounded-t-lg">
                <m.span
                  className={`grid content-center rounded-t-lg p-2 text-white ${PLACES[index]?.step} ${PLACES[index]?.[large ? 'large' : 'small']}`}
                  initial={moving && { y: '100%' }}
                  animate={{ y: 0 }}
                  transition={{ delay, duration: RISE, ease: 'easeOut' }}
                >
                  <span className={`font-extrabold ${large ? 'text-[3em]' : 'text-4xl'}`}>
                    {rank}
                  </span>
                  <FadeIn delay={delay + NAME_AFTER} className="tabular-nums">
                    {formatNumber(score)}
                  </FadeIn>
                </m.span>
              </span>
            </li>
          );
        })}
      </ol>
    </LazyMotion>
  );
}

/** Appears when a podium of `places` is complete, so that a phone does not spoil the big screen. */
export function AfterPodium({ places, children }: { places: number; children: ReactNode }) {
  const complete = places === 0 ? 0 : (places - 1) * NEXT_PLACE + NAME_AFTER + FADE;
  return (
    <LazyMotion features={domAnimation} strict>
      <FadeIn delay={complete} className="block text-center">
        {children}
      </FadeIn>
    </LazyMotion>
  );
}
