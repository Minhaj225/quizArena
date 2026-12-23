import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Draft } from './editorReducer';

export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';

/**
 * Saves the draft after `delayMs` without edits, one request at a time. `revision` must change with
 * every edit. `flush` saves right away and answers whether everything is saved.
 */
export function useAutosave(opts: {
  draft: Draft;
  revision: number;
  save: (draft: Draft) => Promise<void>;
  delayMs?: number;
}): { status: SaveStatus; flush: () => Promise<boolean> } {
  const { draft, revision, save, delayMs = 3000 } = opts;
  const latest = useRef({ draft, revision, save });
  useLayoutEffect(() => {
    latest.current = { draft, revision, save };
  });

  const savedRevision = useRef(revision);
  const running = useRef<Promise<boolean> | null>(null);
  // What the status is made of. The refs above are the truth for the async code.
  const [view, setView] = useState({ saved: revision, saving: false, failed: false });

  /** Sends the current draft. Edits made meanwhile stay unsaved. */
  const saveOnce = useCallback((): Promise<boolean> => {
    const { draft: sent, revision: sentRevision, save: send } = latest.current;
    setView((v) => ({ ...v, saving: true, failed: false }));
    running.current = send(sent)
      .then(
        () => {
          savedRevision.current = sentRevision;
          return true;
        },
        () => false,
      )
      .then((ok) => {
        running.current = null;
        setView({ saved: savedRevision.current, saving: false, failed: !ok });
        return ok;
      });
    return running.current;
  }, []);

  const flush = useCallback(async (): Promise<boolean> => {
    if (running.current) await running.current;
    while (savedRevision.current !== latest.current.revision) {
      if (!(await (running.current ?? saveOnce()))) return false;
    }
    return true;
  }, [saveOnce]);

  useEffect(() => {
    if (revision === savedRevision.current) return;
    const timer = setTimeout(() => {
      void (async () => {
        if (running.current) await running.current;
        // A flush may have saved this edit already, and a later edit has a timer of its own.
        const pending = latest.current.revision === revision && savedRevision.current !== revision;
        if (pending && !running.current) await saveOnce();
      })();
    }, delayMs);
    return () => clearTimeout(timer);
  }, [revision, delayMs, saveOnce]);

  useEffect(() => () => void flush(), [flush]);

  const dirty = view.saved !== revision;
  const status = view.saving ? 'saving' : !dirty ? 'saved' : view.failed ? 'error' : 'dirty';

  useEffect(() => {
    if (status === 'saved') return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [status]);

  return { status, flush };
}
