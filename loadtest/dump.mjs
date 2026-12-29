// Prints what Redis holds about one game. verify.ts sends this file into a server container,
// which has the Redis client, the address and the password. It only reads, and leaves out the
// token hashes of the players.
import { Redis } from 'ioredis';

const gameId = process.argv[2] ?? '';
if (!/^[a-f0-9]{24}$/.test(gameId)) throw new Error('usage: dump.mjs <game id>');
const key = (name) => `g:{${gameId}}:${name}`;
const redis = new Redis(process.env.REDIS_URL, {
  password: process.env.REDIS_PASSWORD || undefined,
});

const state = await redis.hgetall(key('state'));
if (!state.phase) throw new Error(`game ${gameId} is not in Redis (any more)`);
const players = Object.entries(await redis.hgetall(key('players'))).map(([id, json]) => ({
  id,
  kicked: JSON.parse(json).kicked,
}));
const answers = [];
for (let qIndex = 0; qIndex <= Number(state.qIndex); qIndex += 1) {
  for (const [playerId, json] of Object.entries(await redis.hgetall(key(`a:${qIndex}`)))) {
    const { receivedAt, responseMs, points } = JSON.parse(json);
    answers.push({ qIndex, playerId, receivedAt, responseMs, points });
  }
}
const ranking = await redis.zrevrange(key('lb'), 0, -1, 'WITHSCORES');
const board = [];
// Points × 10⁹ + a tie-break: packages/shared/src/scoring.ts
for (let i = 0; i < ranking.length; i += 2) {
  board.push({ id: ranking[i], score: Math.floor(Number(ranking[i + 1]) / 1e9) });
}
await redis.quit();
console.log(
  JSON.stringify({
    ...{ state: { phase: state.phase, qIndex: Number(state.qIndex) }, players, answers, board },
  }),
);
