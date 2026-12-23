/** The last save of each quiz; resolves to whether it worked. */
const tails = new Map<string, Promise<boolean>>();
/** Quizzes whose last save failed. Their edits are only in this tab. */
const failed = new Set<string>();
let flushOpenEditor: (() => Promise<boolean>) | null = null;

/**
 * Runs the saves of one quiz one after another. An editor that was just closed may still be saving
 * when the quiz is opened again, and its older draft must not arrive last.
 */
export function enqueueSave<T>(quizId: string, send: () => Promise<T>): Promise<T> {
  const run = (tails.get(quizId) ?? Promise.resolve(true)).then(send);
  const tail = run.then(
    () => true,
    () => false,
  );
  tails.set(quizId, tail);
  void tail.then((ok) => {
    // Not after forgetSaves(), nor while a newer save is under way.
    if (tails.get(quizId) !== tail) return;
    tails.delete(quizId);
    if (ok) failed.delete(quizId);
    else failed.add(quizId);
  });
  return run;
}

/** The edits do not matter any more: of a quiz that was deleted, or of all after logging out. */
export function forgetSaves(quizId?: string): void {
  if (quizId === undefined) {
    tails.clear();
    failed.clear();
  } else {
    tails.delete(quizId);
    failed.delete(quizId);
  }
}

// Here and not in the editor, which may be closed by the time a save fails.
window.addEventListener('beforeunload', (event) => {
  if (failed.size > 0) event.preventDefault();
});

/** Lets settleSaves() reach the edits of the open editor. Returns the cleanup. */
export function registerEditor(flush: () => Promise<boolean>): () => void {
  flushOpenEditor = flush;
  return () => {
    if (flushOpenEditor === flush) flushOpenEditor = null;
  };
}

/** Saves everything that is still unsaved. False when something could not be saved. */
export async function settleSaves(): Promise<boolean> {
  const flushed = (await flushOpenEditor?.()) ?? true;
  const results = await Promise.all(tails.values());
  return flushed && results.every(Boolean) && failed.size === 0;
}
