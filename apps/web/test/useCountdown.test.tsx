import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useCountdown } from '../src/game/useCountdown';
import { createStore } from '../src/store';
import { connectionActions } from '../src/store/connectionSlice';

const START = 1_800_000_000_000;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function countdown(target: number, offsetMs = 0) {
  const store = createStore();
  const measure = (offset: number) => {
    const now = Date.now();
    const sample = { t0: now, serverNow: now + offset, t1: now };
    store.dispatch(connectionActions.syncSampled({ sample, instance: 's' }));
  };
  measure(offsetMs);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  );
  return { store, measure, ...renderHook(() => useCountdown(target), { wrapper }) };
}
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

it('counts down to the exact moment', async () => {
  const { result } = countdown(START + 2500);
  expect(result.current).toEqual({ secondsLeft: 3, done: false });
  await wait(500);
  expect(result.current.secondsLeft).toBe(2);
  await wait(1999);
  expect(result.current).toEqual({ secondsLeft: 1, done: false });
  await wait(1);
  expect(result.current).toEqual({ secondsLeft: 0, done: true });
});

it.each([5 * 60_000, -5 * 60_000])('is right on a phone whose clock is %i ms off', (wrong) => {
  vi.setSystemTime(START + wrong);
  const { result } = countdown(START + 10_000, -wrong);
  expect(result.current.secondsLeft).toBe(10);
});

it('is done at once when the phone wakes up after the end', () => {
  const { result } = countdown(START + 10_000);
  vi.setSystemTime(START + 60_000);
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  expect(result.current.done).toBe(true);
});

it('does not jump when the connection is replaced', () => {
  vi.setSystemTime(START + 60_000);
  const { result, store } = countdown(START + 10_000, -60_000);
  act(() => void store.dispatch(connectionActions.connected()));
  expect(result.current.secondsLeft).toBe(10);
});
