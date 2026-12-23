import { QUIZ_LIMITS, type Question, type QuestionType, type QuizDto } from '@quizarena/shared';
import { nanoid } from '@reduxjs/toolkit';

export type Draft = { title: string; description: string; questions: Question[] };

export type EditorState = {
  draft: Draft;
  selectedId: string | null;
  /** 0 is what the server has. Goes up with every change of content. */
  revision: number;
};

export type EditorAction =
  | { type: 'metaChanged'; patch: Partial<Pick<Draft, 'title' | 'description'>> }
  | { type: 'questionAdded'; questionType: QuestionType }
  | {
      type: 'questionChanged';
      id: string;
      patch: Partial<Pick<Question, 'text' | 'timeLimitSec' | 'points'>>;
    }
  | { type: 'typeChanged'; id: string; questionType: QuestionType }
  | { type: 'questionMoved'; id: string; by: -1 | 1 }
  | { type: 'questionDuplicated' | 'questionDeleted' | 'selected' | 'optionAdded'; id: string }
  | { type: 'optionChanged'; id: string; optionId: string; text: string }
  | { type: 'optionDeleted' | 'correctToggled'; id: string; optionId: string };

/** `unsaved` holds edits from an earlier visit that the server never got. */
export function initEditor(quiz: QuizDto, unsaved: Draft | null = null): EditorState {
  const { title, description, questions } = unsaved ?? quiz;
  return {
    draft: { title, description, questions },
    selectedId: questions[0]?.id ?? null,
    revision: unsaved ? 1 : 0,
  };
}

const newOptions = (texts: string[]) => texts.map((text) => ({ id: nanoid(), text }));
const optionsFor = (type: QuestionType) =>
  newOptions(type === 'tf' ? ['True', 'False'] : Array<string>(QUIZ_LIMITS.maxOptions).fill(''));

function newQuestion(type: QuestionType): Question {
  return {
    id: nanoid(),
    type,
    text: '',
    options: optionsFor(type),
    correctOptionIds: [],
    timeLimitSec: 20,
    points: 1000,
  };
}

function copyOf(question: Question): Question {
  const newIds = new Map(question.options.map((option) => [option.id, nanoid()]));
  const newId = (id: string) => newIds.get(id) ?? id;
  return {
    ...question,
    id: nanoid(),
    options: question.options.map(({ id, text }) => ({ id: newId(id), text })),
    correctOptionIds: question.correctOptionIds.map(newId),
  };
}

/** Actions on one question. Returns the same object when nothing changes. */
function changeQuestion(question: Question, action: EditorAction): Question {
  const { type, options, correctOptionIds } = question;
  switch (action.type) {
    case 'questionChanged':
      return { ...question, ...action.patch };
    case 'typeChanged':
      if (action.questionType === type) return question;
      if (action.questionType === 'tf') {
        return { ...question, type: 'tf', options: optionsFor('tf'), correctOptionIds: [] };
      }
      return {
        ...question,
        type: action.questionType,
        correctOptionIds:
          action.questionType === 'single' ? correctOptionIds.slice(0, 1) : correctOptionIds,
      };
    case 'optionAdded':
      if (type === 'tf' || options.length >= QUIZ_LIMITS.maxOptions) return question;
      return { ...question, options: [...options, ...newOptions([''])] };
    case 'optionChanged':
      return {
        ...question,
        options: options.map((o) => (o.id === action.optionId ? { ...o, text: action.text } : o)),
      };
    case 'optionDeleted':
      if (options.length <= QUIZ_LIMITS.minOptions) return question;
      return {
        ...question,
        options: options.filter((o) => o.id !== action.optionId),
        correctOptionIds: correctOptionIds.filter((id) => id !== action.optionId),
      };
    case 'correctToggled': {
      if (type !== 'multi') return { ...question, correctOptionIds: [action.optionId] };
      const correct = correctOptionIds.includes(action.optionId)
        ? correctOptionIds.filter((id) => id !== action.optionId)
        : [...correctOptionIds, action.optionId];
      return { ...question, correctOptionIds: correct };
    }
    default:
      return question;
  }
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  const { draft, selectedId, revision } = state;
  const { questions } = draft;
  const changed = (patch: Partial<Draft>, selected = selectedId): EditorState => ({
    draft: { ...draft, ...patch },
    selectedId: selected,
    revision: revision + 1,
  });

  if (action.type === 'metaChanged') return changed(action.patch);
  if (action.type === 'questionAdded') {
    if (questions.length >= QUIZ_LIMITS.questions) return state;
    const added = newQuestion(action.questionType);
    return changed({ questions: [...questions, added] }, added.id);
  }

  const index = questions.findIndex((q) => q.id === action.id);
  const question = questions[index];
  if (!question) return state;

  switch (action.type) {
    case 'selected':
      return { ...state, selectedId: action.id };
    case 'questionMoved': {
      const target = index + action.by;
      if (target < 0 || target >= questions.length) return state;
      return changed({ questions: questions.toSpliced(index, 1).toSpliced(target, 0, question) });
    }
    case 'questionDuplicated': {
      if (questions.length >= QUIZ_LIMITS.questions) return state;
      const copy = copyOf(question);
      return changed({ questions: questions.toSpliced(index + 1, 0, copy) }, copy.id);
    }
    case 'questionDeleted': {
      const rest = questions.toSpliced(index, 1);
      const neighbour = rest[index] ?? rest[index - 1];
      return changed(
        { questions: rest },
        selectedId === action.id ? (neighbour?.id ?? null) : selectedId,
      );
    }
    default: {
      const next = changeQuestion(question, action);
      return next === question ? state : changed({ questions: questions.with(index, next) });
    }
  }
}
