import { describe, expect, it } from 'vitest';
import {
  CreateQuizSchema,
  publishProblems,
  QuestionSchema,
  UpdateQuizSchema,
  type Question,
} from '../src/index.js';

const single: Question = {
  id: 'q1',
  type: 'single',
  text: 'Capital of France?',
  options: [
    { id: 'a', text: 'Paris' },
    { id: 'b', text: 'Rome' },
    { id: 'c', text: 'Oslo' },
  ],
  correctOptionIds: ['a'],
  timeLimitSec: 20,
  points: 1000,
};
const multi: Question = { ...single, id: 'q2', type: 'multi', correctOptionIds: ['a', 'b'] };
const tf: Question = {
  ...single,
  id: 'q3',
  type: 'tf',
  options: [
    { id: 't', text: 'True' },
    { id: 'f', text: 'False' },
  ],
  correctOptionIds: ['f'],
};
const options = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: `o${i}`, text: `Option ${i}` }));

describe('QuestionSchema', () => {
  it('accepts every question type', () => {
    for (const question of [single, multi, tf]) {
      expect(QuestionSchema.parse(question)).toEqual(question);
    }
  });

  it('accepts an unfinished draft', () => {
    const draft = {
      ...single,
      text: '',
      options: options(2).map((o) => ({ ...o, text: '' })),
      correctOptionIds: [],
    };
    expect(QuestionSchema.safeParse(draft).success).toBe(true);
  });

  it.each<[string, object]>([
    ['duplicate option ids', { options: [single.options[0], single.options[0]] }],
    ['an unknown correct id', { correctOptionIds: ['z'] }],
    ['repeated correct ids', { type: 'multi', correctOptionIds: ['a', 'a'] }],
    ['two correct answers on single', { correctOptionIds: ['a', 'b'] }],
    ['three options on true/false', { type: 'tf' }],
    ['one option', { options: options(1), correctOptionIds: [] }],
    ['five options', { options: options(5), correctOptionIds: [] }],
    ['a 4 s limit', { timeLimitSec: 4 }],
    ['a 121 s limit', { timeLimitSec: 121 }],
    ['unlisted points', { points: 750 }],
    ['an id with a dot', { id: 'a.b' }],
    ['a plain-http image', { imageUrl: 'http://x.test/a.png' }],
  ])('rejects %s', (_name, change) => {
    expect(QuestionSchema.safeParse({ ...single, ...change }).success).toBe(false);
  });

  it('accepts an https image', () => {
    const question = { ...single, imageUrl: 'https://x.test/a.png' };
    expect(QuestionSchema.parse(question)).toEqual(question);
  });
});

describe('CreateQuizSchema and UpdateQuizSchema', () => {
  it('needs a title to create, but allows clearing it in a draft', () => {
    expect(CreateQuizSchema.safeParse({ title: ' ' }).success).toBe(false);
    expect(CreateQuizSchema.safeParse({ title: 'Geography' }).success).toBe(true);
    expect(UpdateQuizSchema.safeParse({ title: '' }).success).toBe(true);
  });

  it('allows 50 questions but not 51', () => {
    const questions = (n: number) => Array.from({ length: n }, (_, i) => ({ ...tf, id: `q${i}` }));
    expect(UpdateQuizSchema.safeParse({ questions: questions(50) }).success).toBe(true);
    expect(UpdateQuizSchema.safeParse({ questions: questions(51) }).success).toBe(false);
  });

  it('rejects duplicate question ids', () => {
    expect(UpdateQuizSchema.safeParse({ questions: [single, single] }).success).toBe(false);
  });
});

describe('publishProblems', () => {
  const problemsOf = (change: Partial<Question>) =>
    publishProblems({ title: 'T', questions: [{ ...single, ...change }] });

  it('finds nothing wrong with a complete quiz', () => {
    expect(publishProblems({ title: 'T', questions: [single, multi, tf] })).toEqual([]);
  });

  it('reports a missing title and missing questions', () => {
    expect(publishProblems({ title: ' ', questions: [] })).toEqual([
      { questionId: null, message: 'Add a title' },
      { questionId: null, message: 'Add at least one question' },
    ]);
  });

  it('reports every problem of a question', () => {
    expect(problemsOf({ text: ' ', correctOptionIds: [] })).toEqual([
      { questionId: 'q1', message: 'Question 1: add the question text' },
      { questionId: 'q1', message: 'Question 1: mark the correct answer' },
    ]);
  });

  it('reports blank options once, not also as duplicates', () => {
    const blank = [
      { id: 'a', text: '' },
      { id: 'b', text: ' ' },
    ];
    expect(problemsOf({ options: blank })).toEqual([
      { questionId: 'q1', message: 'Question 1: fill in every option' },
    ]);
  });

  it('reports options that look the same', () => {
    const same = [
      { id: 'a', text: 'Paris' },
      { id: 'b', text: ' paris ' },
    ];
    expect(problemsOf({ options: same })).toEqual([
      { questionId: 'q1', message: 'Question 1: options must be different' },
    ]);
  });
});
