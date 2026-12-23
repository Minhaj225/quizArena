import { UpdateQuizSchema } from '@quizarena/shared';
import type { Draft } from './editorReducer';

/**
 * Unsaved edits, kept in this browser tab until the server has them. They survive a failed save, a
 * reload and an expired login. The user id is part of the key, so another host never sees them.
 */
export const draftKey = (userId: string, quizId: string) => `quizarena:draft:${userId}:${quizId}`;

const DraftSchema = UpdateQuizSchema.required();

export function loadDraft(key: string): Draft | null {
  try {
    const result = DraftSchema.safeParse(JSON.parse(sessionStorage.getItem(key) ?? 'null'));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function storeDraft(key: string, draft: Draft): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(draft));
  } catch {
    // Storage is full or disabled. Autosave still works, only this safety net is missing.
  }
}

/** Forgets the draft once it is saved, unless newer edits have replaced it. */
export function clearDraft(key: string, saved: Draft): void {
  try {
    if (sessionStorage.getItem(key) === JSON.stringify(saved)) sessionStorage.removeItem(key);
  } catch {
    // See storeDraft.
  }
}
