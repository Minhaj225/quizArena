import { randomUUID } from 'node:crypto';
import type {
  Ack,
  CreatedGame,
  GameResultsResponse,
  HostSnapshot,
  LobbyUpdate,
  PublicQuestion,
  Question,
  QuizDto,
  Reveal,
} from '@quizarena/shared';
import { get, openConnection, type Connection } from './connection.js';
import { JOINS_WITHOUT_BYPASS } from './metrics.js';
import { playPlayer } from './player.js';
import type { PlayerRecord, QuestionTimes, Recording } from './recording.js';

/** Artillery needs a while to start, and is downloaded the first time. */
const FIRST_PLAYER_MS = 120_000;
/** When nobody has joined for this long, nobody else will. */
const NO_MORE_PLAYERS_MS = 15_000;
/** Everyone syncs the clock after joining. */
const SETTLE_MS = 2000;
const SAVE_MS = 60_000;

export type RunOptions = {
  target: string;
  /** The address of the web app: the API takes writes only from there. */
  origin: string;
  account: { email: string; password: string };
  /** Creates the account when the login fails. */
  register: boolean;
  bypass: string;
  players: number;
  questions: number;
  timeLimitSec: number;
  revealPauseMs: number;
  log: (line: string) => void;
  signal?: AbortSignal;
  /** Resolves when all players are done. */
  startPlayers: (code: string) => Promise<PlayerRecord[]>;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The REST API as the web app uses it, with the login cookie. */
async function logIn(opts: RunOptions) {
  const { target, origin, account } = opts;
  let cookie = '';
  async function call(method: string, path: string, body?: object): Promise<Response> {
    return fetch(`${target}/api${path}`, {
      method,
      headers: { origin, cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
  async function rest<T>(method: string, path: string, body?: object): Promise<T> {
    const res = await call(method, path, body);
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
    return (text ? JSON.parse(text) : {}) as T;
  }
  let res = await call('POST', '/auth/login', account);
  if (res.status === 401 && opts.register) {
    res = await call('POST', '/auth/register', { ...account, name: 'Load test' });
  }
  if (!res.ok) throw new Error(`Login failed: ${res.status} ${await res.text()}`);
  cookie = res.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');
  return { rest, cookie };
}

const question = (n: number, timeLimitSec: number): Question => ({
  id: `q${n}`,
  type: 'single',
  text: `Load test question ${n}: which option is right?`,
  options: ['a', 'b', 'c', 'd'].map((id) => ({ id, text: `Option ${id.toUpperCase()}` })),
  correctOptionIds: ['a'],
  timeLimitSec,
  points: 1000,
});

/** Without a bypass the server refuses the 61st join, and the measurement would be worthless. */
async function checkBypass({ target, bypass }: RunOptions, code: string): Promise<void> {
  const probe = openConnection({ url: `${target}/play`, bypass, restore: () => Promise.resolve() });
  // The same request again and again takes one seat. It is the latecomer's name, who comes next.
  const join = { code, nickname: 'Bypass check', clientMsgId: randomUUID() };
  const acks = await Promise.all(
    Array.from({ length: JOINS_WITHOUT_BYPASS + 1 }, () => probe.ask('player:join', join)),
  ).finally(() => probe.close());
  if (acks.some(({ ack }) => !ack.ok && ack.code === 'RATE_LIMITED')) {
    throw new Error(
      'The server does not accept this BYPASS_TOKEN. It must equal RATE_LIMIT_BYPASS_TOKEN in the .env of the server, whose replicas must have been restarted since. Wait a minute before you try again.',
    );
  }
  const refused = acks.find(({ ack }) => !ack.ok)?.ack as Extract<Ack<unknown>, { ok: false }>;
  if (refused) throw new Error(`Joining failed: ${refused.code}`);
}

/** Follows the game as its host, over any number of connections. */
function attach(target: string, cookie: string, gameId: string) {
  const times = new Map<number, QuestionTimes>();
  const seen = { count: 0, phase: 'LOBBY', revealed: -1, asked: -1 };
  const names = new Map<string, string>();

  function asked({ qIndex, startsAt, endsAt }: PublicQuestion): void {
    seen.asked = Math.max(seen.asked, qIndex);
    if (!times.has(qIndex)) times.set(qIndex, { qIndex, startsAt, endsAt, revealAt: 0 });
  }
  function revealed({ qIndex, revealAt }: Reveal): void {
    const question = times.get(qIndex);
    if (question) question.revealAt = revealAt;
    seen.revealed = Math.max(seen.revealed, qIndex);
  }
  const connection: Connection = openConnection({
    url: `${target}/host`,
    cookie,
    async restore(send) {
      const ack = await send('host:attach', { gameId, role: 'control' });
      if (!ack.ok) throw new Error(ack.code);
      const { snapshot } = ack.data as { snapshot: HostSnapshot };
      seen.count = snapshot.playerCount;
      seen.phase = snapshot.phase;
      if (snapshot.question) asked(snapshot.question);
      if (snapshot.reveal) revealed(snapshot.reveal);
    },
  });
  const { socket } = connection;
  socket.on(
    'lobby:update',
    ({ count, players }: LobbyUpdate & { players: HostSnapshot['players'] }) => {
      seen.count = count;
      players.forEach(({ id, nickname }) => names.set(nickname, id));
    },
  );
  socket.on('question:show', asked);
  socket.on('question:reveal', revealed);
  socket.on('game:ended', () => (seen.phase = 'ENDED'));
  return { connection, seen, names, times };
}

/** Creates a game, plays it with the players it is given, and returns what everyone saw. */
export async function runGame(opts: RunOptions): Promise<Recording> {
  const { target, bypass, players: requested, questions: total, log, signal } = opts;
  const startedAt = new Date().toISOString();
  const { rest, cookie } = await logIn(opts);
  const { id: quizId } = await rest<QuizDto>('POST', '/quizzes', { title: 'Load test' });
  const questions = Array.from({ length: total }, (_, i) => question(i + 1, opts.timeLimitSec));
  await rest('PATCH', `/quizzes/${quizId}`, { questions });
  await rest('POST', `/quizzes/${quizId}/publish`);
  const { gameId, code } = await rest<CreatedGame>('POST', '/games', { quizId });
  // The game has its own copy. Without this, every run would leave a quiz on the dashboard.
  await rest('DELETE', `/quizzes/${quizId}`);
  log(`game ${gameId}, code ${code}`);

  const { connection, seen, names, times } = attach(target, cookie, gameId);
  const command = (event: string, payload: object = {}) =>
    get(connection, event, { gameId, ...payload });

  async function until(what: string, reached: () => boolean, ms: number): Promise<void> {
    const deadline = Date.now() + ms;
    while (!reached()) {
      if (signal?.aborted) throw new Error('Interrupted: the game was ended on the server');
      if (connection.refusal()) throw new Error(`Host connection refused: ${connection.refusal()}`);
      if (Date.now() > deadline) throw new Error(`Gave up waiting for ${what}`);
      await sleep(5);
    }
  }
  const pause = (ms: number) => {
    const at = Date.now() + ms;
    return until('', () => Date.now() >= at, ms + 1000);
  };

  try {
    await until('the host connection', () => connection.socket.connected, 15_000);
    if (requested + 1 > JOINS_WITHOUT_BYPASS) {
      await checkBypass(opts, code);
      await until('the probe', () => names.has('Bypass check'), 5000);
      await command('player:kick', { playerId: names.get('Bypass check') });
      await until('an empty lobby', () => seen.count === 0, 5000);
    }
    const latecomer = playPlayer({ target, code, bypass, nickname: 'Latecomer', late: true });
    await until('the latecomer', () => seen.count >= 1, 10_000);

    const playing = opts.startPlayers(code);
    let failed: Error | undefined;
    playing.catch((err: Error) => (failed = err));
    let last = { count: 1, at: Date.now() };
    await until(
      'players',
      () => {
        if (failed) throw failed;
        if (seen.count > last.count) last = { count: seen.count, at: Date.now() };
        const patience = last.count === 1 ? FIRST_PLAYER_MS : NO_MORE_PLAYERS_MS;
        return seen.count >= requested + 1 || Date.now() - last.at > patience;
      },
      600_000,
    );
    if (seen.count === 1) throw new Error('Not one player joined');
    log(`${seen.count - 1} of ${requested} players are in`);
    await pause(SETTLE_MS);

    await command('game:start');
    for (let qIndex = 0; qIndex < total; qIndex += 1) {
      await until(`question ${qIndex + 1}`, () => seen.asked >= qIndex, 30_000);
      log(`question ${qIndex + 1} shown`);
      await until(`reveal ${qIndex + 1}`, () => seen.revealed >= qIndex, 60_000);
      await pause(opts.revealPauseMs);
      await command('question:next', { qIndex });
    }
    await until('the podium', () => seen.phase === 'ENDED', 30_000);
    log('game over, waiting for the results');

    const [records, late] = await Promise.all([playing, latecomer]);
    const saved = await savedScores();
    return {
      ...{ gameId, target, startedAt, requested, players: records, latecomer: late, saved },
      questions: [...times.values()].sort((a, b) => a.qIndex - b.qIndex),
      loaderLagP99Ms: 0,
    };
  } catch (err) {
    // Otherwise it stays open on the server for hours, with everyone waiting.
    await command('game:end').catch(() => log('the game could not be ended on the server'));
    throw err;
  } finally {
    connection.close();
  }

  async function savedScores(): Promise<Recording['saved']> {
    const deadline = Date.now() + SAVE_MS;
    while (Date.now() < deadline) {
      const answer = await rest<GameResultsResponse>('GET', `/games/${gameId}`);
      if (answer.state === 'saved') {
        return answer.results.players.map(({ id, score }) => ({ id, score }));
      }
      await sleep(500);
    }
    throw new Error('The game was not saved within a minute');
  }
}
