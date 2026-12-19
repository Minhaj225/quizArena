import mongoose from 'mongoose';
import type { Logger } from '../logger.js';

let listening = false;

export async function connectMongo(uri: string, logger: Logger): Promise<typeof mongoose> {
  // Once: a failed first connection is retried by calling this again.
  if (!listening) {
    listening = true;
    mongoose.connection.on('disconnected', () => logger.warn('mongo disconnected'));
    mongoose.connection.on('reconnected', () => logger.info('mongo reconnected'));
  }
  await mongoose.connect(uri, { maxPoolSize: 10, serverSelectionTimeoutMS: 5000 });
  return mongoose;
}

export async function mongoReady(): Promise<boolean> {
  const { readyState, db } = mongoose.connection;
  if (readyState !== mongoose.ConnectionStates.connected || !db) return false;
  const result = await db.admin().ping();
  return result.ok === 1;
}
