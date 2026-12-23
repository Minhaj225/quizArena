import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Draft } from '../src/editor/editorReducer';
import { useAutosave } from '../src/editor/useAutosave';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** A save that stays open until the test settles it. */
function manualSave() {
  const pending: { resolve: () => void; reject: (err: Error) => void }[] = [];
  const save = () => new Promise<void>((resolve, reject) => pending.push({ resolve, reject }));
  const next = () => {
    const call = pending.shift();
    if (!call) throw new Error('no save is running');
    return call;
  };
  return {
    save,
    succeed: () => act(() => Promise.resolve(next().resolve())),
    fail: () => act(() => Promise.resolve(next().reject(new Error('offline')))),
  };
}

function setup(save: (draft: Draft) => Promise<void> = () => Promise.resolve()) {
  let revision = 0;
  const spy = vi.fn(save);
  const props = () => ({
    draft: { title: `v${revision}`, description: '', questions: [] },
    revision,
    save: spy,
  });
  const statuses: string[] = [];
  const hook = renderHook(
    (p: ReturnType<typeof props>) => {
      const autosave = useAutosave(p);
      statuses.push(autosave.status);
      return autosave;
    },
    { initialProps: props() },
  );
  return {
    statuses,
    save: spy,
    saved: () => spy.mock.calls.map(([draft]) => draft.title),
    status: () => hook.result.current.status,
    flush: () => hook.result.current.flush(),
    unmount: hook.unmount,
    edit: () => {
      revision += 1;
      hook.rerender(props());
    },
  };
}

describe('useAutosave', () => {
  it('saves after three seconds without edits', async () => {
    const t = setup();
    expect(t.status()).toBe('saved');
    t.edit();
    expect(t.status()).toBe('dirty');
    await wait(2999);
    expect(t.saved()).toEqual([]);
    await wait(1);
    expect(t.saved()).toEqual(['v1']);
    expect(t.status()).toBe('saved');
    await wait(10_000);
    expect(t.saved()).toEqual(['v1']);
  });

  it('starts the delay again on every edit', async () => {
    const t = setup();
    t.edit();
    await wait(2000);
    t.edit();
    await wait(2000);
    expect(t.saved()).toEqual([]);
    await wait(1000);
    expect(t.saved()).toEqual(['v2']);
  });

  it.each([
    ['before', 1000],
    ['after', 5000],
  ])('saves an edit made during a slow save that ends %s its delay', async (_name, slow) => {
    const server = manualSave();
    const t = setup(server.save);
    t.edit();
    await wait(3000);
    t.statuses.length = 0;
    t.edit();
    await wait(slow);
    expect(t.saved()).toEqual(['v1']);
    await server.succeed();
    await wait(3000);
    expect(t.saved()).toEqual(['v1', 'v2']);
    expect(t.statuses).not.toContain('saved');
    await server.succeed();
    expect(t.status()).toBe('saved');
  });

  it('flush waits for a running save and then sends the newer draft', async () => {
    const server = manualSave();
    const t = setup(server.save);
    t.edit();
    await wait(3000);
    t.edit();
    let result: boolean | undefined;
    act(() => void t.flush().then((ok) => (result = ok)));
    expect(t.saved()).toEqual(['v1']);
    await server.succeed();
    expect(t.saved()).toEqual(['v1', 'v2']);
    expect(result).toBeUndefined();
    await server.succeed();
    expect(result).toBe(true);
    await wait(10_000);
    expect(t.saved()).toEqual(['v1', 'v2']);
  });

  it('flush sends nothing when everything is saved', async () => {
    const t = setup();
    expect(await t.flush()).toBe(true);
    expect(t.saved()).toEqual([]);
  });

  it('keeps a failed draft and tries again on flush or on the next edit', async () => {
    const server = manualSave();
    const t = setup(server.save);
    t.edit();
    await wait(3000);
    await server.fail();
    expect(t.status()).toBe('error');

    let result: boolean | undefined;
    act(() => void t.flush().then((ok) => (result = ok)));
    await server.fail();
    expect(result).toBe(false);

    t.edit();
    await wait(3000);
    await server.succeed();
    expect(t.saved()).toEqual(['v1', 'v1', 'v2']);
    expect(t.status()).toBe('saved');
  });

  it('saves at once when leaving with unsaved edits', async () => {
    const t = setup();
    t.edit();
    t.unmount();
    expect(t.saved()).toEqual(['v1']);
    await wait(10_000);
    expect(t.saved()).toEqual(['v1']);
  });

  it('sends newer edits at once when leaving during a save', async () => {
    const server = manualSave();
    const t = setup(server.save);
    t.edit();
    await wait(3000);
    t.edit();
    t.unmount();
    expect(t.saved()).toEqual(['v1', 'v2']);
    await server.succeed();
    await server.succeed();
    await wait(10_000);
    expect(t.saved()).toEqual(['v1', 'v2']);
  });

  it('sends each edit once when leaving during a flush', async () => {
    const server = manualSave();
    const t = setup(server.save);
    t.edit();
    act(() => void t.flush());
    t.edit();
    t.unmount();
    await server.succeed();
    await wait(0);
    expect(t.saved()).toEqual(['v1', 'v2']);
  });

  it('does not repeat a running save that already has the latest edit', async () => {
    const server = manualSave();
    const t = setup(server.save);
    t.edit();
    await wait(3000);
    t.unmount();
    await server.succeed();
    expect(t.saved()).toEqual(['v1']);
  });

  it('treats a draft that starts with edits as unsaved', async () => {
    const save = vi.fn(() => Promise.resolve());
    const draft = { title: 'restored', description: '', questions: [] };
    const hook = renderHook(() => useAutosave({ draft, revision: 1, save }));
    expect(hook.result.current.status).toBe('dirty');
    await wait(3000);
    expect(save).toHaveBeenCalledOnce();
    expect(hook.result.current.status).toBe('saved');
  });

  it('sends nothing when leaving without unsaved edits', async () => {
    const t = setup();
    t.edit();
    await wait(3000);
    t.unmount();
    expect(t.saved()).toEqual(['v1']);
  });

  it('warns before closing the tab only while something is unsaved', async () => {
    const t = setup();
    const close = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(close()).toBe(false);
    t.edit();
    expect(close()).toBe(true);
    await wait(3000);
    expect(close()).toBe(false);
  });
});
