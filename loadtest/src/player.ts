import { randomUUID } from 'node:crypto';
import {
  bestOffset,
  type ClockSample,
  type PlayerResult,
  type PlayerSnapshot,
  type PublicQuestion,
  type RankedPlayer,
  type TimeSyncResponse,
} from '@quizarena/shared';
import { get, openConnection, type Send } from './connection.js';
import type { PlayerRecord } from './recording.js';

const SYNC_ROUNDS = 5;
/** Longer than any question takes. A game that is this silent was given up by its host. */
const SILENCE_MS = 150_000;
/** After the end of a question, for the latecomer. More than the clock sync can be wrong. */
const LATE_BY_MS = 50;

/** PLAN.md D17: every player answers after a random 1 to 8 seconds. */
export const thinkingTimeMs = (): number => 1000 + Math.random() * 7000;

const pick = <T>(items: T[]): T => items[Math.floor(Math.random() * items.length)] as T;

type Seat = { gameId: string; playerId: string; rejoinToken: string };

/** One phone, from joining to the podium. Never rejects: what went wrong is in the record. */
export async function playPlayer(opts: {
  target: string;
  code: string;
  nickname: string;
  bypass: string;
  answerDelayMs?: () => number;
  /** Answers only when the question is over. */
  late?: boolean;
  onJoined?: () => void;
  /** For the live report of Artillery. */
  onAck?: (ms: number) => void;
}): Promise<PlayerRecord> {
  const { target, code, nickname, bypass, answerDelayMs = thinkingTimeMs } = opts;
  const record: PlayerRecord = {
    ...{ nickname, playerId: null, joinError: null, rttMs: 0, offsetMs: 0, disconnects: 0 },
    ...{ finalScore: null, ended: false, shows: [], leaderboards: [], answers: [] },
  };
  let seat: Seat | undefined;
  let finish = () => {};
  const finished = new Promise<void>((resolve) => (finish = resolve));
  const planned = new Set<number>();
  const answering: Promise<void>[] = [];

  async function answer(
    { qIndex, options, endsAt }: PublicQuestion,
    waitMs: number,
    cameLate: boolean,
  ) {
    const before = connection.disconnects();
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    if (!seat) return;
    // The app locks its buttons at the end of the question.
    if (Date.now() + record.offsetMs > endsAt && !opts.late) {
      const interrupted = cameLate || connection.disconnects() > before;
      record.answers.push({ qIndex, ackMs: null, code: 'NOT_SENT', interrupted });
      return;
    }
    const payload = {
      ...{ gameId: seat.gameId, qIndex, optionIds: [pick(options).id] },
      clientMsgId: randomUUID(),
    };
    const sentAt = performance.now();
    try {
      const { ack, interrupted } = await connection.ask('answer:submit', payload);
      const ackMs = performance.now() - sentAt;
      const accepted = ack.ok && 'duplicate' in (ack.data as object) ? 'DUPLICATE' : 'OK';
      record.answers.push({ qIndex, ackMs, code: ack.ok ? accepted : ack.code, interrupted });
      if (ack.ok) opts.onAck?.(ackMs);
    } catch {
      record.answers.push({ qIndex, ackMs: null, code: 'TIMEOUT', interrupted: true });
    }
  }

  /** `cameLate`: the question was only found after a reconnect. */
  function plan(question: PublicQuestion, cameLate = false): void {
    if (planned.has(question.qIndex)) return;
    planned.add(question.qIndex);
    const at = opts.late ? question.endsAt + LATE_BY_MS : question.startsAt + answerDelayMs();
    answering.push(answer(question, at - (Date.now() + record.offsetMs), cameLate));
  }

  function take({ phase, question, me }: PlayerSnapshot): void {
    if (phase === 'QUESTION' && question && me.canAnswer && !me.answer) plan(question, true);
    record.finalScore = me.score;
    if (phase === 'ENDED') {
      record.ended = true;
      finish();
    }
  }

  const connection = openConnection({
    url: `${target}/play`,
    bypass,
    async restore(send: Send) {
      if (!seat) return;
      const { playerId, rejoinToken } = seat;
      const ack = await send('player:rejoin', { code, playerId, rejoinToken });
      if (!ack.ok) throw new Error(ack.code);
      take((ack.data as { snapshot: PlayerSnapshot }).snapshot);
    },
  });
  const { socket } = connection;

  let silence = setTimeout(finish, SILENCE_MS);
  socket.onAny(() => {
    clearTimeout(silence);
    silence = setTimeout(finish, SILENCE_MS);
  });
  // A replica may repeat itself after a crash. What counts is when a message came first.
  const first = (seen: { qIndex: number }[], qIndex: number) =>
    !seen.some((other) => other.qIndex === qIndex);
  socket.on('question:show', (question: PublicQuestion) => {
    const at = Date.now();
    if (first(record.shows, question.qIndex)) record.shows.push({ qIndex: question.qIndex, at });
    plan(question);
  });
  socket.on(
    'leaderboard:update',
    ({ qIndex, revealAt }: { qIndex: number; top: RankedPlayer[]; revealAt: number }) => {
      const at = Date.now();
      if (first(record.leaderboards, qIndex)) record.leaderboards.push({ qIndex, revealAt, at });
    },
  );
  socket.on('player:result', ({ totalScore }: PlayerResult) => (record.finalScore = totalScore));
  socket.on('player:kicked', finish);
  socket.on('game:ended', () => {
    record.ended = true;
    finish();
  });

  async function syncClock(): Promise<void> {
    const samples: ClockSample[] = [];
    for (let i = 0; i < SYNC_ROUNDS; i += 1) {
      const t0 = Date.now();
      const { serverNow } = await get<TimeSyncResponse>(connection, 'time:sync', { t0 });
      samples.push({ t0, serverNow, t1: Date.now() });
    }
    Object.assign(record, bestOffset(samples));
  }

  try {
    const join = { code, nickname, clientMsgId: randomUUID() };
    const { ack } = await connection.ask('player:join', join);
    if (ack.ok) {
      seat = ack.data as Seat;
      record.playerId = seat.playerId;
      await syncClock();
      opts.onJoined?.();
      await finished;
      await Promise.all(answering);
    } else {
      record.joinError = ack.code;
    }
  } catch (err) {
    record.joinError ??= (err as Error).message;
  }
  clearTimeout(silence);
  record.disconnects = connection.disconnects();
  connection.close();
  return record;
}
