import mongoose from 'mongoose';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { connectMongo } from '../src/infra/mongo.js';

describe('connectMongo', () => {
  it('does not add listeners each time the connection is retried', async () => {
    const logger = pino({ level: 'silent' });
    const listeners = () =>
      mongoose.connection.listenerCount('disconnected') +
      mongoose.connection.listenerCount('reconnected');
    // An invalid scheme fails immediately, without waiting for server selection.
    await expect(connectMongo('nope://x', logger)).rejects.toThrow();
    const afterFirst = listeners();
    await expect(connectMongo('nope://x', logger)).rejects.toThrow();
    await expect(connectMongo('nope://x', logger)).rejects.toThrow();
    expect(listeners()).toBe(afterFirst);
  });
});
