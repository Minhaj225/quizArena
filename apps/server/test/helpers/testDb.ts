import mongoose from 'mongoose';
import { afterAll, beforeAll } from 'vitest';

const uri = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017/quizarena-test';

/** MongoDB waits for the disk to create collections: 9 s were measured next to a Docker build. */
const SETUP_MS = 60_000;

/** Gives a test file its own database, because test files run in parallel. */
export function useTestDb(name: string): void {
  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: `quizarena-test-${name}` });
    await mongoose.connection.dropDatabase();
    // Unique indexes are part of the behaviour under test, so wait until they exist.
    await Promise.all(Object.values(mongoose.models).map((model) => model.syncIndexes()));
  }, SETUP_MS);
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }, SETUP_MS);
}
