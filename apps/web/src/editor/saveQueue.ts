/** The last save of each quiz; resolves to whether it worked. */
const tails = new Map<string, Promise<boolean>>();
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
  void tail.then(() => {
    if (tails.get(quizId) === tail) tails.delete(quizId);
  });
  return run;
}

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
  return flushed && results.every(Boolean);
}
