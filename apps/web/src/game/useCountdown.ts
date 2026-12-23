import { useEffect, useState } from 'react';
import { useAppSelector } from '../store';

/** Counts down to a moment on the server's clock, whatever this device's clock says. */
export function useCountdown(target: number): { secondsLeft: number; done: boolean } {
  const offset = useAppSelector((state) => state.connection.offsetMs ?? state.game.offsetMs);
  const secondsUntil = () => Math.max(0, Math.ceil((target - Date.now() - offset) / 1000));
  const [secondsLeft, setSecondsLeft] = useState(secondsUntil);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      clearTimeout(timer);
      const left = target - Date.now() - offset;
      setSecondsLeft(Math.max(0, Math.ceil(left / 1000)));
      // Wakes up exactly when the number changes.
      if (left > 0) timer = setTimeout(tick, Math.ceil(left % 1000 || 1000));
    }
    tick();
    // Timers stand still while a phone sleeps.
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [target, offset]);

  return { secondsLeft, done: secondsLeft === 0 };
}
