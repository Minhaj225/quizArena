import { wasAccepted } from './metrics.js';
import type { Recording } from './recording.js';

/** What Redis holds about a finished game. Its times come from the clock of Redis. */
export type Dump = {
  state: { phase: string; qIndex: number };
  players: { id: string; kicked: boolean }[];
  answers: {
    qIndex: number;
    playerId: string;
    receivedAt: number;
    responseMs: number;
    points: number;
  }[];
  board: { id: string; score: number }[];
};

/** Compares what the players saw with what the server stored. Empty: everything agrees. */
export function check(run: Recording, stored: Dump): string[] {
  const seated = [...run.players, run.latecomer].flatMap((player) =>
    player.playerId === null ? [] : [{ ...player, id: player.playerId }],
  );
  if (stored.answers.length === 0 || run.players.every(({ playerId }) => playerId === null)) {
    return ['There is nothing to check: no players or no stored answers'];
  }
  const found: string[] = [];
  if (stored.state.phase !== 'ENDED') {
    found.push(`The game has not ended: it is in ${stored.state.phase}`);
  }

  // Every stored answer came in time.
  const times = new Map(run.questions.map((question) => [question.qIndex, question]));
  for (const { qIndex, playerId, receivedAt, responseMs } of stored.answers) {
    const where = `Question ${qIndex + 1}, ${playerId}`;
    const question = times.get(qIndex);
    if (!question) {
      found.push(`${where}: stored, but nobody saw this question`);
      continue;
    }
    const startsAt = receivedAt - responseMs;
    if (startsAt !== question.startsAt) {
      found.push(`${where}: the start in Redis and on the phones differ`);
    }
    if (receivedAt > question.endsAt) {
      found.push(`${where}: stored ${receivedAt - question.endsAt} ms after the end`);
    } else if (receivedAt > question.revealAt) {
      found.push(`${where}: stored ${receivedAt - question.revealAt} ms after the reveal`);
    }
  }

  // No answer was lost, and none appeared from nowhere.
  const key = (qIndex: number, id: string) => `${qIndex} ${id}`;
  const inRedis = new Set(stored.answers.map((a) => key(a.qIndex, a.playerId)));
  for (const { qIndex } of run.questions) {
    for (const { id, answers } of seated) {
      const where = `Question ${qIndex + 1}, ${id}`;
      const told = answers.find((answer) => answer.qIndex === qIndex);
      const isStored = inRedis.has(key(qIndex, id));
      if (told && wasAccepted(told) && !isStored) found.push(`${where}: accepted, but not stored`);
      if (!told && isStored) found.push(`${where}: stored, but the player never sent one`);
      // Without an ack the player does not know, so both are right.
      if (told && !wasAccepted(told) && told.code !== 'TIMEOUT' && isStored) {
        found.push(`${where}: stored, but the player was told ${told.code}`);
      }
    }
  }

  // The answers, Redis, the phones and MongoDB agree on every score.
  const present = new Set(stored.players.filter(({ kicked }) => !kicked).map(({ id }) => id));
  const board = new Map(stored.board.map(({ id, score }) => [id, score]));
  const saved = new Map(run.saved.map(({ id, score }) => [id, score]));
  for (const { id, finalScore } of seated) {
    if (!present.delete(id)) {
      found.push(`${id}: not among the players in Redis`);
      continue;
    }
    const sum = stored.answers
      .filter(({ playerId }) => playerId === id)
      .reduce((total, { points }) => total + points, 0);
    const others: [string, number | null | undefined][] = [
      ['Redis has', board.get(id)],
      ['the phone showed', finalScore],
      ['MongoDB has', saved.get(id)],
    ];
    const wrong = others.filter(([, score]) => score !== sum);
    if (wrong.length > 0) {
      const list = wrong.map(([who, score]) => `${who} ${score ?? 'nothing'}`).join(', ');
      found.push(`${id}: the stored answers add up to ${sum}, but ${list}`);
    }
  }
  for (const id of present) found.push(`${id}: in Redis, but not in this run`);
  return found;
}
