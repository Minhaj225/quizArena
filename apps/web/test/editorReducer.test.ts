import {
  QuestionSchema,
  QUIZ_LIMITS,
  type Question,
  type QuestionType,
  type QuizDto,
} from '@quizarena/shared';
import { describe, expect, it } from 'vitest';
import {
  editorReducer,
  initEditor,
  type EditorAction,
  type EditorState,
} from '../src/editor/editorReducer';

const question = (id: string, change: Partial<Question> = {}): Question => ({
  id,
  type: 'multi',
  text: `Text ${id}`,
  options: ['a', 'b', 'c'].map((o) => ({ id: o, text: o })),
  correctOptionIds: ['a', 'b'],
  timeLimitSec: 20,
  points: 1000,
  ...change,
});

const start = (...questions: Question[]): EditorState =>
  initEditor({
    id: 'quiz',
    title: 'T',
    description: '',
    status: 'draft',
    questions,
    createdAt: '',
    updatedAt: '',
  } satisfies QuizDto);

/** Applies the actions, checking that no state ever holds a question the server would refuse. */
function run(state: EditorState, ...actions: EditorAction[]): EditorState {
  return actions.reduce((current, action) => {
    const next = editorReducer(current, action);
    for (const q of next.draft.questions) expect(QuestionSchema.safeParse(q).success).toBe(true);
    return next;
  }, state);
}
const ids = (state: EditorState) => state.draft.questions.map((q) => q.id);
const first = (state: EditorState) => state.draft.questions[0] as Question;

describe('questions', () => {
  it('starts with the first question selected and nothing changed', () => {
    expect(start(question('q1'), question('q2'))).toMatchObject({ selectedId: 'q1', revision: 0 });
    expect(start().selectedId).toBeNull();
  });

  it.each<[QuestionType, string[]]>([
    ['single', ['', '', '', '']],
    ['multi', ['', '', '', '']],
    ['tf', ['True', 'False']],
  ])('adds a %s question and selects it', (questionType, texts) => {
    const state = run(start(question('q1')), { type: 'questionAdded', questionType });
    const added = state.draft.questions[1] as Question;
    expect(added).toMatchObject({
      type: questionType,
      text: '',
      correctOptionIds: [],
      timeLimitSec: 20,
      points: 1000,
    });
    expect(added.options.map((o) => o.text)).toEqual(texts);
    expect(state).toMatchObject({ selectedId: added.id, revision: 1 });
  });

  it('stops at 50 questions', () => {
    const many = Array.from({ length: QUIZ_LIMITS.questions }, (_, i) => question(`q${i}`));
    const full = start(...many);
    expect(run(full, { type: 'questionAdded', questionType: 'tf' })).toBe(full);
    expect(run(full, { type: 'questionDuplicated', id: 'q0' })).toBe(full);
  });

  it('changes fields of one question', () => {
    const state = run(start(question('q1'), question('q2')), {
      type: 'questionChanged',
      id: 'q2',
      patch: { text: 'New', timeLimitSec: 60, points: 0 },
    });
    expect(state.draft.questions).toEqual([
      question('q1'),
      question('q2', { text: 'New', timeLimitSec: 60, points: 0 }),
    ]);
  });

  it('moves up and down, and ignores moves past the ends', () => {
    const state = start(question('q1'), question('q2'), question('q3'));
    expect(ids(run(state, { type: 'questionMoved', id: 'q1', by: 1 }))).toEqual(['q2', 'q1', 'q3']);
    expect(ids(run(state, { type: 'questionMoved', id: 'q3', by: -1 }))).toEqual([
      'q1',
      'q3',
      'q2',
    ]);
    expect(run(state, { type: 'questionMoved', id: 'q1', by: -1 })).toBe(state);
    expect(run(state, { type: 'questionMoved', id: 'q3', by: 1 })).toBe(state);
  });

  it('duplicates below the original with new ids and the same answers', () => {
    const state = run(start(question('q1'), question('q2')), {
      type: 'questionDuplicated',
      id: 'q1',
    });
    const [original, copy, last] = state.draft.questions as [Question, Question, Question];
    expect(last.id).toBe('q2');
    expect(copy.id).not.toBe('q1');
    expect(copy.text).toBe(original.text);
    expect(copy.options.map((o) => o.text)).toEqual(['a', 'b', 'c']);
    expect(copy.options.some((o) => ['a', 'b', 'c'].includes(o.id))).toBe(false);
    expect(copy.correctOptionIds).toEqual([copy.options[0]?.id, copy.options[1]?.id]);
    expect(state.selectedId).toBe(copy.id);
  });

  it('selects a neighbour after deleting', () => {
    const state = start(question('q1'), question('q2'), question('q3'));
    const middle = run(
      state,
      { type: 'selected', id: 'q2' },
      { type: 'questionDeleted', id: 'q2' },
    );
    expect(middle.selectedId).toBe('q3');
    const last = run(middle, { type: 'questionDeleted', id: 'q3' });
    expect(last.selectedId).toBe('q1');
    expect(run(last, { type: 'questionDeleted', id: 'q1' }).selectedId).toBeNull();
  });

  it('keeps the selection when another question is deleted', () => {
    const state = run(start(question('q1'), question('q2')), { type: 'questionDeleted', id: 'q2' });
    expect(state.selectedId).toBe('q1');
  });
});

describe('question types', () => {
  it('keeps only the first correct answer when multi becomes single', () => {
    const state = run(start(question('q1')), {
      type: 'typeChanged',
      id: 'q1',
      questionType: 'single',
    });
    expect(first(state)).toMatchObject({ type: 'single', correctOptionIds: ['a'] });
    expect(first(state).options).toHaveLength(3);
  });

  it('replaces the options and clears the answer for true/false', () => {
    const state = run(start(question('q1')), { type: 'typeChanged', id: 'q1', questionType: 'tf' });
    expect(first(state).options.map((o) => o.text)).toEqual(['True', 'False']);
    expect(first(state).correctOptionIds).toEqual([]);
  });

  it('ignores a change to the same type', () => {
    const state = start(question('q1'));
    expect(run(state, { type: 'typeChanged', id: 'q1', questionType: 'multi' })).toBe(state);
  });
});

describe('options', () => {
  it('adds up to four, and none to true/false', () => {
    const four = run(start(question('q1')), { type: 'optionAdded', id: 'q1' });
    expect(first(four).options.map((o) => o.text)).toEqual(['a', 'b', 'c', '']);
    expect(run(four, { type: 'optionAdded', id: 'q1' })).toBe(four);
    const tf = run(four, { type: 'typeChanged', id: 'q1', questionType: 'tf' });
    expect(run(tf, { type: 'optionAdded', id: 'q1' })).toBe(tf);
  });

  it('forgets a deleted option as a correct answer, and keeps at least two', () => {
    const two = run(start(question('q1')), { type: 'optionDeleted', id: 'q1', optionId: 'a' });
    expect(first(two).options.map((o) => o.id)).toEqual(['b', 'c']);
    expect(first(two).correctOptionIds).toEqual(['b']);
    expect(run(two, { type: 'optionDeleted', id: 'q1', optionId: 'b' })).toBe(two);
  });

  it('changes the text of one option', () => {
    const action = { type: 'optionChanged', id: 'q1', optionId: 'b', text: 'Rome' } as const;
    const state = run(start(question('q1')), action);
    expect(first(state).options.map((o) => o.text)).toEqual(['a', 'Rome', 'c']);
  });

  it('toggles answers on multi and switches the answer on single', () => {
    const toggle = (optionId: string) => ({ type: 'correctToggled', id: 'q1', optionId }) as const;
    const multi = run(start(question('q1')), toggle('a'), toggle('c'));
    expect(first(multi).correctOptionIds).toEqual(['b', 'c']);
    const single = start(question('q1', { type: 'single', correctOptionIds: ['a'] }));
    expect(first(run(single, toggle('c'))).correctOptionIds).toEqual(['c']);
  });
});

describe('revision', () => {
  it('counts changes of content but not of the selection', () => {
    const state = run(
      start(question('q1'), question('q2')),
      { type: 'metaChanged', patch: { title: 'New' } },
      { type: 'selected', id: 'q2' },
    );
    expect(state.draft.title).toBe('New');
    expect(state).toMatchObject({ selectedId: 'q2', revision: 1 });
  });
});
