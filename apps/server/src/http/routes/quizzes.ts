import {
  CreateQuizSchema,
  ErrorCode,
  publishProblems,
  QUIZ_LIMITS,
  UpdateQuizSchema,
  type QuizDto,
  type QuizSummaryDto,
} from '@quizarena/shared';
import { Router, type Request, type Response } from 'express';
import { Error as MongooseError, isValidObjectId, Types, type HydratedDocument } from 'mongoose';
import type { Config } from '../../config.js';
import { QuizModel, type Quiz } from '../../models/quiz.js';
import { HttpError, notFound, parseBody } from '../errors.js';
import { requireAuth, userIdOf } from '../middleware/requireAuth.js';

type QuizDocument = HydratedDocument<Quiz>;

function toDto(quiz: QuizDocument): QuizDto {
  const { title, description, status, questions, createdAt, updatedAt } = quiz.toObject();
  return {
    id: quiz.id,
    title,
    description,
    status,
    questions,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}

/** Someone else's quiz looks exactly like a missing one. */
async function findOwn(req: Request, res: Response): Promise<QuizDocument> {
  const { id } = req.params;
  const quiz = isValidObjectId(id)
    ? await QuizModel.findOne({ _id: id, ownerId: userIdOf(res) })
    : null;
  if (!quiz) throw notFound('Quiz');
  return quiz;
}

async function save(quiz: QuizDocument): Promise<void> {
  try {
    await quiz.save();
  } catch (err) {
    if (!(err instanceof MongooseError.VersionError)) throw err;
    const message = 'The quiz was changed at the same time. Try again.';
    throw new HttpError(409, ErrorCode.CONFLICT, message);
  }
}

function copyTitle(title: string): string {
  const suffix = ' (copy)';
  return title.slice(0, QUIZ_LIMITS.title - suffix.length) + suffix;
}

export function quizRoutes({ config }: { config: Config }): Router {
  const router = Router();
  router.use(requireAuth(config));

  router.get('/', async (_req, res) => {
    // $size runs in the database, so the questions themselves are not transferred.
    const quizzes = await QuizModel.aggregate<
      Pick<Quiz, 'title' | 'status' | 'updatedAt'> & { _id: Types.ObjectId; questionCount: number }
    >([
      { $match: { ownerId: new Types.ObjectId(userIdOf(res)) } },
      { $sort: { updatedAt: -1 } },
      { $project: { title: 1, status: 1, updatedAt: 1, questionCount: { $size: '$questions' } } },
    ]);
    const body: QuizSummaryDto[] = quizzes.map(({ _id, updatedAt, ...rest }) => ({
      id: _id.toString(),
      ...rest,
      updatedAt: updatedAt.toISOString(),
    }));
    res.json(body);
  });

  router.post('/', async (req, res) => {
    const body = parseBody(CreateQuizSchema, req);
    const quiz = await QuizModel.create({ ...body, ownerId: userIdOf(res) });
    res.status(201).json(toDto(quiz));
  });

  router.get('/:id', async (req, res) => {
    res.json(toDto(await findOwn(req, res)));
  });

  router.patch('/:id', async (req, res) => {
    const body = parseBody(UpdateQuizSchema, req);
    const quiz = await findOwn(req, res);
    quiz.set(body);
    if (publishProblems(toDto(quiz)).length > 0) quiz.status = 'draft';
    await save(quiz);
    res.json(toDto(quiz));
  });

  router.delete('/:id', async (req, res) => {
    const quiz = await findOwn(req, res);
    await quiz.deleteOne();
    res.status(204).end();
  });

  router.post('/:id/duplicate', async (req, res) => {
    const { title, description, questions } = toDto(await findOwn(req, res));
    const copy = await QuizModel.create({
      ownerId: userIdOf(res),
      title: copyTitle(title),
      description,
      questions,
    });
    res.status(201).json(toDto(copy));
  });

  router.post('/:id/publish', async (req, res) => {
    const quiz = await findOwn(req, res);
    const problems = publishProblems(toDto(quiz));
    if (problems.length > 0) {
      const message = 'The quiz is not finished yet';
      throw new HttpError(422, ErrorCode.QUIZ_INCOMPLETE, message, { problems });
    }
    quiz.status = 'published';
    await save(quiz);
    res.json(toDto(quiz));
  });

  return router;
}
