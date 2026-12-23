import { z } from 'zod';

export const QUIZ_LIMITS = {
  questions: 50,
  minOptions: 2,
  maxOptions: 4,
  title: 120,
  description: 500,
  questionText: 300,
  optionText: 120,
} as const;

/** The choices the editor offers. The schema accepts any whole number from 5 to 120. */
export const TIME_LIMITS_SEC = [5, 10, 15, 20, 30, 45, 60, 90, 120] as const;
export const POINTS = [0, 500, 1000, 2000] as const;

// Ids become Redis hash fields and Mongo map keys, so no dots, dollars or colons.
const id = z.string().regex(/^[A-Za-z0-9_-]{1,36}$/, 'Invalid id');

const unique = (values: string[]) => new Set(values).size === values.length;

/** Accepts unfinished questions, but never inconsistent ones. See publishProblems(). */
export const QuestionSchema = z
  .object({
    id,
    type: z.enum(['single', 'multi', 'tf']),
    text: z.string().max(QUIZ_LIMITS.questionText),
    options: z
      .array(z.object({ id, text: z.string().max(QUIZ_LIMITS.optionText) }))
      .min(QUIZ_LIMITS.minOptions)
      .max(QUIZ_LIMITS.maxOptions),
    correctOptionIds: z.array(id),
    timeLimitSec: z.number().int().min(5).max(120),
    points: z.literal(POINTS),
    imageUrl: z.url({ protocol: /^https$/ }).optional(),
  })
  .superRefine(({ type, options, correctOptionIds }, ctx) => {
    const problem = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    const optionIds = options.map((option) => option.id);
    if (!unique(optionIds)) problem('options', 'Option ids must be unique');
    if (type === 'tf' && options.length !== 2) problem('options', 'True/false has two options');
    if (!unique(correctOptionIds)) problem('correctOptionIds', 'Correct ids must be unique');
    if (!correctOptionIds.every((correct) => optionIds.includes(correct))) {
      problem('correctOptionIds', 'Correct ids must be option ids');
    }
    if (type !== 'multi' && correctOptionIds.length > 1) {
      problem('correctOptionIds', 'Only one answer can be correct');
    }
  });
export type Question = z.infer<typeof QuestionSchema>;
export type QuestionType = Question['type'];

const description = z.string().max(QUIZ_LIMITS.description);

export const CreateQuizSchema = z.object({
  title: z.string().trim().min(1, 'Enter a title').max(QUIZ_LIMITS.title),
  description: description.optional(),
});
export type CreateQuizBody = z.infer<typeof CreateQuizSchema>;

export const UpdateQuizSchema = z.object({
  title: z.string().max(QUIZ_LIMITS.title).optional(),
  description: description.optional(),
  questions: z
    .array(QuestionSchema)
    .max(QUIZ_LIMITS.questions)
    .refine((questions) => unique(questions.map((q) => q.id)), 'Question ids must be unique')
    .optional(),
});
export type UpdateQuizBody = z.infer<typeof UpdateQuizSchema>;

export type QuizStatus = 'draft' | 'published';

export type QuizDto = {
  id: string;
  title: string;
  description: string;
  status: QuizStatus;
  questions: Question[];
  createdAt: string;
  updatedAt: string;
};

export type QuizSummaryDto = {
  id: string;
  title: string;
  status: QuizStatus;
  questionCount: number;
  updatedAt: string;
};

/** `questionId` is null when the problem is about the quiz itself. */
export type PublishProblem = { questionId: string | null; message: string };

/** What still has to be done before the quiz can be played. Empty means publishable. */
export function publishProblems(quiz: Pick<QuizDto, 'title' | 'questions'>): PublishProblem[] {
  const problems: PublishProblem[] = [];
  if (!quiz.title.trim()) problems.push({ questionId: null, message: 'Add a title' });
  if (quiz.questions.length === 0) {
    problems.push({ questionId: null, message: 'Add at least one question' });
  }
  quiz.questions.forEach((question, index) => {
    const add = (message: string) =>
      problems.push({ questionId: question.id, message: `Question ${index + 1}: ${message}` });
    const optionTexts = question.options.map((option) => option.text.trim().toLowerCase());
    if (!question.text.trim()) add('add the question text');
    if (optionTexts.includes('')) add('fill in every option');
    else if (!unique(optionTexts)) add('options must be different');
    if (question.correctOptionIds.length === 0) add('mark the correct answer');
  });
  return problems;
}
