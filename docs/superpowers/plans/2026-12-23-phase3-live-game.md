# Phase 3 — Live Game Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A host runs a published quiz live: players join by code or QR, answer on their phones, and see scores after every question, and the game survives a replica dying mid-question.

**Architecture:** All game state lives in Redis and changes only through atomic Lua scripts (`gameStore`). A `gameService` runs those scripts, schedules BullMQ close timers and broadcasts the result. Socket handlers only validate, authorise and call the service. On the web, one socket middleware feeds a `gameSlice`; the player, host and projector views render that slice.

**Tech Stack:** Existing stack, plus server: `bullmq` 6, `obscenity` 0.4; web: `qrcode.react` 4. `motion` waits for the podium animation in Phase 4.

**Spec:** `PLAN.md` (D3, D4, D5, D6, D8 `game-timers`, D9 rejoin, D11, D12, D17, §3.2, §3.3, §4, §5 Phase 3) and `DEPLOYMENT.md` (§9.1).

## Global Constraints

- Full PLAN.md scope: nothing in Phase 3 is cut. Saving results, analytics, CSV, email, `/metrics` and the podium animation are Phase 4; Playwright e2e and the load test are Phase 5.
- Redis `TIME` is the only clock that judges answers: accepted when `startsAt <= now <= endsAt`. `startsAt` = now + 3000 ms, `endsAt` = `startsAt` + time limit.
- Every transition is a compare-and-set on `(phase, qIndex)`. Repeating one is harmless and still acks `ok: true`.
- Correct answers never leave the server before the reveal: not in `question:show`, snapshots or `question:progress`.
- Max 600 players per game. Nickname 2–20 characters. Room code: 6 random digits. Game keys live 6 h, renewed on every transition.
- Limits: joins 60/min per IP, room lookups 60/min per IP, answers 5/s per socket. Rejoining does not count as joining: after a replica restart a whole classroom rejoins from one IP.
- Every client event has an ack `{ok:true,data}|{ok:false,code,message}` and a zod-validated payload. Clients time out after 5 s and retry with the same `clientMsgId`.
- Someone else's game answers `NOT_FOUND`, like a missing one.
- No call to MongoDB between game creation and game end.
- Host sockets must work with the interim cross-site cookies (`COOKIE_SAMESITE=none`). Players need no cookies.
- `PROTOCOL_VERSION` stays 1: this phase only adds events.
- No new environment variables. No change to compose, Caddy or `redis.conf`.
- Coverage: server ≥ 70% lines, game engine (`src/game/`, `shared/src/scoring.ts`) ≥ 95%; both enforced by `pnpm test`.
- One commit per task on `phase3-live-game`. Never push. Stage files by name.

## Decisions to approve

PLAN.md is silent on these, or needs an amendment. Approving this plan approves them. Items marked *tested* were tried against real Redis while writing this plan.

1. **D8, job ids use hyphens** (`{gameId}-{qIndex}-close`). BullMQ rejects `{gameId}:persist` and `{gameId}:report` (*tested*: "Custom Id cannot contain :"), so all ids get one format. Close jobs are also removed as soon as they finish, because BullMQ ignores a new job while a finished one with the same id is kept (*tested*).
2. **§3.3, players get only the player count in `lobby:update`**; hosts get the full list, with `connected` for greying out chips. Sending 500 names to 500 phones on each join would be the largest traffic in the system. Players do not see each other's names in the lobby.
3. **`player:join` carries a `clientMsgId`.** Without it, a player whose ack got lost retries and is told that their own nickname is taken. `g:{id}:nicks` becomes a hash (nickname → playerId) for this.
4. **D6, `room:{code}` is kept for 1 h after the end** instead of being deleted, so reloading the phone on the podium still works. New players can no longer join.
5. **Ending a game during a question reveals that question first**, so the final scores never contain points nobody saw.
6. **D5, the "earlier join wins" tie-break is encoded in the player id.** The approved sorted-set score holds points and answer time only. Redis orders equal scores by member name, so ids start with a number that counts down from 9999 (*tested*).
7. **Nickname filter gets an allow list.** The standard list blocks Harshit, Dikshit, Akshit, Rakshit, Nishit, Shital, Dickson and more (*tested*). The allow list lets these through and still blocks the bad words; more names can be added in one file.
8. **D15, image limit 270 → 290 MB unpacked.** The image is at about 268 MB, and BullMQ with its dependencies adds about 10 MB. Download size grows by about 2–3 MB.

Smaller notes: the error code `ROOM_FULL` is added (named in D3, missing from §3.3). `GAME_STARTED` is left out, because late joining is allowed and nothing could trigger it. `lobby:update` also says whether the host is connected, for "Waiting for the host…".

## Review Focus

1. **A replica dies between starting a question and announcing it** → the question still closes, and everyone catches up when the host reconnects. Pinned in Tasks 3 and 5.
2. **A join or answer ack is lost and the client retries** → one player, one scored answer. Pinned in Tasks 2 and 6.
3. **The host's login token expires during a long game, then the socket drops** → the client refreshes the login and reconnects, without a trip to the login page. Pinned in Task 6.
4. **Events arrive out of order around a reconnect** (an old snapshot after a newer reveal) → the screen never goes back. Pinned in Task 6.
5. **A phone's clock is minutes wrong, or the phone sleeps during a question** → the countdown is right, and on waking it shows the current state. Pinned in Tasks 6 and 7.

---

## File Structure

```
packages/shared/src/scoring.ts            computeScore(), leaderboardScore()
packages/shared/src/game.ts               limits, payload schemas, snapshots, socket contracts
packages/shared/src/protocol.ts           + error codes, both namespaces' event maps
apps/server/src/game/keys.ts              key names, TTLs
apps/server/src/game/scripts.ts           Lua sources, registered with defineCommand
apps/server/src/game/gameStore.ts         typed access to game state; no sockets, no jobs
apps/server/src/game/timers.ts            BullMQ queue + worker for close-question
apps/server/src/game/gameService.ts       use cases: change state → timer → broadcast
apps/server/src/game/nickname.ts          normalise + filter
apps/server/src/http/routes/{games,rooms}.ts
apps/server/src/http/middleware/rateLimit.ts   + take(), usable without a Response
apps/server/src/socket/{server,on,clientIp,presence}.ts
apps/server/src/socket/handlers/{host,player}.ts
apps/server/test/helpers/{startInstance,gameClient}.ts
apps/web/src/socket/{client,middleware,request}.ts
apps/web/src/game/{gameSlice,gameThunks,seatStore,useCountdown}.ts
apps/web/src/game/{AnswerGrid,Countdown,DistributionBars,Leaderboard,Podium,ConnectionBanner,QrJoin}.tsx
apps/web/src/pages/{PlayPage,HostPage,ProjectorPage}.tsx
apps/web/src/pages/useHostQuiz.ts         create a game and open its host page
```

---

### Task 1: Shared scoring and game contracts

**Files:**
- Create: `packages/shared/src/scoring.ts`, `packages/shared/src/game.ts`, `packages/shared/test/scoring.test.ts`, `packages/shared/test/game.test.ts`
- Modify: `packages/shared/src/protocol.ts`, `packages/shared/src/index.ts`

**Interfaces — Produces:**

```ts
// scoring.ts
type ScoreInput = { points: number; correct: boolean; responseMs: number; timeLimitMs: number; streak: number };
computeScore(input: ScoreInput): { points: number; streak: number }        // D5; `streak` in = before this answer
leaderboardScore(totalPoints: number, cumCorrectMs: number): number        // D5 zscore
pointsOf(zscore: number): number                                           // Math.floor(zscore / 1e9)

// game.ts
GAME_LIMITS = { players: 600, nicknameMin: 2, nicknameMax: 20, countdownMs: 3000, top: 10, podium: 3 }
type GamePhase = 'LOBBY' | 'QUESTION' | 'REVEAL' | 'ENDED';
type RankedPlayer = { rank: number; nickname: string; score: number };
type PublicQuestion = { qIndex: number; total: number; type: QuestionType; text: string;
  options: { id: string; text: string }[]; points: number; startsAt: number; endsAt: number };
type Reveal = { qIndex: number; correctOptionIds: string[]; distribution: Record<string, number>; revealAt: number };
type PlayerResult = { qIndex: number; correct: boolean; points: number; totalScore: number; rank: number; streak: number };
type LobbyPlayer = { id: string; nickname: string; connected: boolean };
type SnapshotBase = { gameId: string; code: string; title: string; phase: GamePhase; locked: boolean;
  hostConnected: boolean; playerCount: number; qIndex: number; total: number; question: PublicQuestion | null;   // QUESTION and REVEAL
  reveal: Reveal | null; top: RankedPlayer[]; podium: RankedPlayer[] | null; serverNow: number };
type PlayerSnapshot = SnapshotBase & { me: { id: string; nickname: string; score: number; rank: number;
  streak: number; canAnswer: boolean; answer: string[] | null; result: PlayerResult | null } };
type HostSnapshot = SnapshotBase & { players: LobbyPlayer[]; answered: number; expected: number };
type RoomInfo = { exists: boolean; locked: boolean; phase: GamePhase | null };
type CreatedGame = { gameId: string; code: string };
isNewer(a: { phase: GamePhase; qIndex: number }, b: typeof a): boolean     // LOBBY < Q0 < R0 < Q1 < … < ENDED
```

Schemas, one per client event in PLAN.md §3.3: `JoinSchema {code, nickname, clientMsgId}`, `RejoinSchema`, `AnswerSchema {gameId, qIndex, optionIds (1–4, unique), clientMsgId}`, `AttachSchema`, `LockSchema`, `KickSchema`, `GameRefSchema`, `QuestionRefSchema`, plus `CreateGameSchema {quizId}`. `code` is `/^\d{6}$/`, `gameId` is `/^[a-f0-9]{24}$/`, `clientMsgId` is a uuid.

`protocol.ts`: `PlayClientToServerEvents`, `PlayServerToClientEvents`, `HostClientToServerEvents`, `HostServerToClientEvents` as in §3.3 with decisions 2 and 3; `lobby:update` also carries `hostConnected`, for "Waiting for the host…"; `question:show` carries `PublicQuestion & { serverNow: number }`. Error codes added: `ROOM_LOCKED, ROOM_FULL, NICKNAME_TAKEN, NICKNAME_REJECTED, WINDOW_CLOSED, NOT_STARTED, KICKED`.

- [ ] **Step 1: Write failing tests.** Scoring, with exact values for a 1000-point, 20 s question: instantly, streak 0 → `{1000, 1}`; at 10 s → 750; at 20 s → 500; wrong → `{0, 0}`; streak before = 3, instantly → 1300; streak before = 9 → 1500; 0-point question, correct → `{0, streak + 1}`. `leaderboardScore`: more points beats less time; equal points, less time wins; `leaderboardScore(150_000, 0)` is a safe integer; `pointsOf` round-trips. `isNewer` over the order above, and false for equal states. Schemas: reject a 5-digit code, repeated option ids, an empty answer, an unknown role.
- [ ] **Step 2:** `pnpm --filter @quizarena/shared test` → FAIL, modules missing.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm --filter @quizarena/shared test && pnpm typecheck` → exit 0.
- [ ] **Step 5:** Commit `feat(shared): scoring and live game contracts`.

---

### Task 2: Game state in Redis

**Files:**
- Create: `apps/server/src/game/{keys,scripts,gameStore,nickname}.ts`, `apps/server/test/{gameStore,scoringParity,nickname}.test.ts`
- Modify: `apps/server/package.json` (`obscenity`), `apps/server/vitest.config.ts` (95% line threshold for `src/game/**`)

**Interfaces:**
- Consumes: Task 1 types; `Question` from shared.
- Produces:

```ts
createGameStore(redis: Redis, opts?: { now?: () => number }): GameStore    // `now` replaces Redis TIME, for edge tests
type GameQuiz = { title: string; questions: Question[] };
type Online = { host: boolean; players: Set<string> };                      // from presence, Task 4
type Outcome = { changed: boolean };                                       // false: already done, or no longer applies
interface GameStore {
  create(g: { gameId: string; hostId: string; quizId: string; quiz: GameQuiz }): Promise<string>;   // code
  findRoom(code: string): Promise<{ gameId: string; phase: GamePhase; locked: boolean } | null>;
  state(gameId: string): Promise<GameState | null>;                        // GameState includes hostId
  join(p: { gameId: string; nickname: string; tokenHash: string; clientMsgId: string }):
    Promise<{ ok: true; playerId: string } | { ok: false; code: ErrorCode }>;
  checkSeat(p: { gameId: string; playerId: string; tokenHash: string }): Promise<'OK' | 'KICKED' | 'NOT_FOUND'>;
  setLocked(gameId: string, locked: boolean): Promise<void>;
  kick(gameId: string, playerId: string): Promise<{ changed: boolean; allAnswered: boolean }>;
  start(gameId: string): Promise<Outcome & { reason?: 'NO_PLAYERS' }>;
  submit(p: { gameId: string; playerId: string; qIndex: number; optionIds: string[] }):
    Promise<{ ok: true; duplicate: boolean; answered: number; allAnswered: boolean } | { ok: false; code: ErrorCode }>;
  close(gameId: string, qIndex: number): Promise<Outcome>;                 // QUESTION(i) → REVEAL(i)
  next(gameId: string, qIndex: number): Promise<Outcome>;                  // REVEAL(i) → QUESTION(i+1) or ENDED
  end(gameId: string): Promise<Outcome>;                                   // LOBBY or REVEAL → ENDED
  results(gameId: string, qIndex: number): Promise<{ playerId: string; result: PlayerResult }[]>;
  playerSnapshot(gameId: string, playerId: string, online: Online): Promise<PlayerSnapshot | null>;
  hostSnapshot(gameId: string, online: Online): Promise<HostSnapshot | null>;
}
normaliseNickname(raw: string): { ok: true; nickname: string } | { ok: false; code: ErrorCode }
```

Rules the signatures do not show:
- Keys as in D6, with decisions 3 and 4. The current question's correct ids, option ids, points and limit are copied into `:state` when it starts, so `submit` never parses the quiz.
- A player record has `fromQ`, the first question they may answer: 0 when joining in the lobby, otherwise `qIndex + 1`. Submitting earlier returns `NOT_STARTED`. `expected` is the number of active players when the question starts; `allAnswered` is `answered >= expected`. Kicking an eligible player lowers `expected`, and `answered` too if they had answered.
- `close` resets the streak of eligible players who did not answer.
- Lua: write zscores with `string.format('%.0f', …)`, because the default formatting rounds them (*tested*). `cjson` turns `[]` into `{}`, so option ids are passed as comma-joined strings. Rounding is `math.floor(x + 0.5)`.
- Nickname: NFKC, trimmed, inner whitespace collapsed, 2–20 characters; control and zero-width characters → `NICKNAME_REJECTED`. Uniqueness ignores case.

- [ ] **Step 1: Write failing tests** on real Redis:
  - **Window:** answer at `startsAt - 1` → `NOT_STARTED`; at `startsAt` and exactly `endsAt` → accepted; at `endsAt + 1` → `WINDOW_CLOSED`; for the wrong `qIndex` → `WINDOW_CLOSED`.
  - **De-dup:** 20 simultaneous submits by one player → scored once, 19 duplicates, distribution total 1. A duplicate with another option changes nothing.
  - **Answers:** `multi` needs the exact set; an unknown option id, or two options on `single`, → `BAD_REQUEST`; a kicked player → `KICKED`.
  - **Join:** two simultaneous joins as "Ana" and "ANA" → one `NICKNAME_TAKEN`; the same `clientMsgId` again → the same playerId and one player; player 601 → `ROOM_FULL`; locked → `ROOM_LOCKED`; ended → `NOT_FOUND`.
  - **Late join:** cannot answer the current question, does not hold up `allAnswered`, can answer the next.
  - **Transitions:** 10 simultaneous `close(0)` → exactly one `changed`; `next(0)` twice → question 1, not 2; `next` on the last question → ENDED; `start` without players → `NO_PLAYERS`; `end` during QUESTION → unchanged.
  - **Ranking:** more points first, then less answer time, then earlier join; kicked players are gone from `top`, `results` and ranks.
  - **Secrecy:** `JSON.stringify` of both snapshots during QUESTION contains no `correctOptionIds`.
  - **TTL:** every `g:{id}:*` key has a TTL of about 6 h after a transition; the room key about 1 h after the end.
  - **Parity:** 2,000 random inputs through the submit script and `computeScore` → identical points and streak.
  - **Nicknames:** `sh1t`, `fuuuck`, `b1tch` rejected; Harshit, Dikshita, Akshit, Shital, Kshitij, Dickson, Hitesh and Ankush accepted.
- [ ] **Step 2:** `pnpm --filter server exec vitest run test/gameStore.test.ts test/scoringParity.test.ts test/nickname.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command → PASS; `pnpm --filter server test` → exit 0 with `src/game` ≥ 95% lines.
- [ ] **Step 5:** Commit `feat(server): live game state in redis`.

---

### Task 3: Timers, game service, REST endpoints

**Files:**
- Create: `apps/server/src/game/{timers,gameService}.ts`, `apps/server/src/http/routes/{games,rooms}.ts`, `apps/server/test/{gameService,games.api}.test.ts`
- Modify: `apps/server/src/http/api.ts`, `apps/server/src/http/middleware/rateLimit.ts`, `apps/server/package.json` (`bullmq`), `apps/server/test/helpers/testApi.ts`

**Interfaces:**
- Consumes: `GameStore`.
- Produces:

```ts
createTimers(deps: { redis: Redis; logger: Logger; prefix?: string; onDue: (gameId: string, qIndex: number) => Promise<void> }): Timers
interface Timers {
  schedule(gameId: string, qIndex: number, delayMs: number): Promise<void>;   // idempotent
  closeNow(gameId: string, qIndex: number): Promise<void>;                    // promote; add with delay 0 if there is no job
  close(): Promise<void>;
}
interface Broadcaster {                                                       // implemented by the socket layer in Task 4
  toGame<E extends …>(gameId: string, event: E, payload: …): void;            // hosts and players
  toHosts(…): void; toPlayers(…): void; toPlayer(playerId: string, …): void;
  removePlayer(gameId: string, playerId: string): void;
  online(gameId: string): Promise<Online>;
}
createGameService(deps: { store: GameStore; timers: Timers; out: Broadcaster; logger: Logger }): GameService
// GameService: join, rejoin, submit, lock, kick, start, closeQuestion, next, end, attach, onDue, announce
RateLimit.take(key: string): Promise<number | null>                           // ms to wait, or null when allowed
```

- `announce(gameId)` reads the state and broadcasts what fits the phase: `question:show`, or `question:reveal` + `leaderboard:update` + one `player:result` each, or `game:ended`. Every transition calls it, also when `changed` is false. So a retried job or a repeated click repairs a broadcast lost in a crash. Clients ignore repeats.
- `attach` (role `control`) and `rejoin` call `timers.schedule` with the remaining time when the phase is QUESTION. That restores a timer lost in a crash. `attach` with role `control` also calls `announce`.
- `end` during QUESTION closes the question, announces it, then ends (decision 5).
- `question:progress` and `lobby:update` go out at most 4 times a second per game and replica, and the last one is always sent.
- Worker: attempts 5, exponential backoff 200 ms, `removeOnComplete: true`, `lockDuration` and `stalledInterval` 5 s, so a job held by a dying replica is picked up in seconds instead of the default 30.
- `prefix` separates parallel test files and a running dev server, which share one Redis.

REST: `POST /api/games {quizId}` (login needed; own quiz, else 404; not published → 422 `QUIZ_INCOMPLETE`) → 201 `CreatedGame`; `gameId` is a new ObjectId. `GET /api/rooms/:code` (no login) → `RoomInfo`; unknown, malformed or ended → `exists: false`.

- [ ] **Step 1: Write failing tests.** With a recording `Broadcaster` and real Redis: start → `question:show` without correct answers, and a 5 s question reveals itself; all answered → reveal within 500 ms; two services on one Redis, both told to close → results identical, `changed` once; `onDue` for a question that is already revealed → broadcasts again, scores unchanged; timer job deleted, then `attach` → question still closes; `closeNow` without a job → closes; `end` during a question → reveal before `game:ended`; 50 answers in 200 ms → at most 2 progress events, the last with the full count. REST: the cases above, plus the 61st lookup in a minute → 429.
- [ ] **Step 2:** `pnpm --filter server exec vitest run test/gameService.test.ts test/games.api.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm --filter server test` → exit 0, thresholds met.
- [ ] **Step 5:** Commit `feat(server): question timers, game service, game endpoints`.

---

### Task 4: Socket handlers

**Files:**
- Create: `apps/server/src/socket/{on,clientIp,presence}.ts`, `apps/server/src/socket/handlers/{host,player}.ts`, `apps/server/test/{gameSocket,clientIp}.test.ts`, `apps/server/test/helpers/gameClient.ts`
- Modify: `apps/server/src/socket/server.ts`, `apps/server/src/socket/handlers/timeSync.ts`, `apps/server/src/index.ts`, `apps/server/test/helpers/startInstance.ts`

**Interfaces:**
- Consumes: `GameService`, `Broadcaster`, `authenticate()`, `RateLimit.take()`.
- Produces:

```ts
on(socket, event, schema, handler: (payload) => Promise<data>): void   // finds the ack, validates, maps GameError → code, logs gameId/playerId/duration
clientIp(handshake: Handshake, trustProxy: number): string             // the trustProxy-th address from the right of X-Forwarded-For
startInstance(opts): Promise<{ url; io; close(): Promise<void>; kill(): Promise<void> }>   // kill: drops sockets and Redis at once, no clean shutdown
```

- `/host` handshake: protocol check, then `authenticate(cookie)`; failure → `connect_error` `UNAUTHORIZED`. Both namespaces answer `time:sync`. Every host event checks `state.hostId`.
- Rooms as in D4. Handlers join the rooms first and read the snapshot after, so nothing is missed in between.
- The player's identity comes from `socket.data`, set by join or rejoin, never from a payload. Tokens: 32 random bytes, base64url; Redis stores the SHA-256; compared with `timingSafeEqual`.
- Presence comes from `fetchSockets()` across replicas, not from counters, which would be wrong after a crash.
- Kick: emit `player:kicked`, then remove the player's sockets from the game rooms.
- Shutdown order: stop HTTP → close the worker (finishes a running job) → socket.io → queue → Redis → Mongo.

- [ ] **Step 1: Write failing tests** on one instance: `/host` without a cookie → `UNAUTHORIZED`; attaching to another host's game → `NOT_FOUND`; a player socket cannot emit host events; each malformed payload → `BAD_REQUEST`, and a missing ack does not crash the server; join → host sees the player, players see only `{count, locked, hostConnected}`; host leaves → `hostConnected: false`; disconnect → host sees `connected: false`; kick → `player:kicked`, later answers and rejoin → `KICKED`; rejoin with a wrong token → `NOT_FOUND`; rejoin mid-question → same score, own answer, remaining time; 6th answer in a second → `RATE_LIMITED`; 61st join per IP and minute → `RATE_LIMITED`, while a rejoin from that IP works. `clientIp`: a forged leading `X-Forwarded-For` entry is ignored with `trustProxy` 1; with 0 the header is ignored.
- [ ] **Step 2:** `pnpm --filter server exec vitest run test/gameSocket.test.ts test/clientIp.test.ts` → FAIL.
- [ ] **Step 3:** Implement and wire up `index.ts`.
- [ ] **Step 4:** `pnpm --filter server test && pnpm typecheck && pnpm lint` → exit 0.
- [ ] **Step 5:** Commit `feat(server): host and player socket events`.

---

### Task 5: Two replicas

**Files:**
- Create: `apps/server/test/twoInstances.test.ts`
- Modify: whatever the tests show to be wrong

- [ ] **Step 1: Write the tests** (D17). Two instances share one Redis; the host is on A, players on A and B:
  - full 3-question game with all types → every client sees the same reveals and podium, and scores equal `computeScore`;
  - an answer after `endsAt` → `WINDOW_CLOSED`; the same answer sent on A and B → scored once;
  - a player drops from B and rejoins on A → same score, rank and streak;
  - `kill()` A mid-question → B closes the question on time (within 2 s), the host attaches to B, clicks Next, the game finishes, and all scores are intact;
  - `kill()` A straight after the start transition, before its broadcast and timer (injected `Broadcaster` and `Timers` that do nothing) → after the host attaches to B, players on B get the question and it closes.
- [ ] **Step 2:** `pnpm --filter server exec vitest run test/twoInstances.test.ts` → these cover code that exists, so check that each can fail: disable the matching rule (`HSETNX`, `announce` in `attach`, `schedule` in `attach`) and see its test fail, then restore it.
- [ ] **Step 3:** Run the file 10 times → 10 passes. A flaky run is a bug to find, not to retry.
- [ ] **Step 4:** Commit `test(server): full game across two replicas`.

---

### Task 6: Web socket layer and game state

**Files:**
- Create: `apps/web/src/socket/request.ts`, `apps/web/src/game/{gameSlice,gameThunks,seatStore,useCountdown}.ts`, `apps/web/test/{gameSlice,gameSocket,useCountdown}.test.ts(x)`, `apps/web/test/helpers/fakeSocket.ts`
- Modify: `apps/web/src/socket/{client,middleware}.ts`, `apps/web/src/store/{index,connectionSlice}.ts`, `apps/web/src/pages/StatusPage.tsx`, `apps/web/src/api/api.ts` (`createGame`, `getRoom`), existing middleware and slice tests

**Interfaces — Produces:**

```ts
connectionActions.connectRequested(ns: 'play' | 'host'); connectionActions.disconnectRequested()
type GameState = { snapshot: PlayerSnapshot | HostSnapshot | null; notice: 'KICKED' | 'REJOIN_FAILED' | 'NOT_FOUND' | null; pendingAnswer: string[] | null };
joinGame({ code, nickname }), rejoinGame({ code }), submitAnswer({ optionIds })            // player thunks
attachHost({ gameId, role }), setLocked, kickPlayer, startGame, closeQuestion, nextQuestion, endGame   // host thunks
seatStore: loadSeat(code) / saveSeat(code, { gameId, playerId, rejoinToken }) / clearSeat(code)        // localStorage
useCountdown(target: number): { secondsLeft: number; done: boolean }                                    // uses the clock offset
```

- One namespace is connected at a time; asking for the other closes the first. Logging out disconnects `/host`.
- `request()` emits with a 5 s timeout and retries twice with the same payload, waiting for the connection first.
- After every reconnect the middleware rejoins (player) or attaches (host) before anything else. `KICKED` or `NOT_FOUND` clears the seat and stops.
- `connect_error UNAUTHORIZED` → force a `getMe` request, which refreshes the login through the existing shared refresh, then connect again. A `null` user leads to the login page through `RequireAuth`. At most one attempt per successful connection.
- The slice drops events and snapshots that are older than what it shows (`isNewer`); same-phase events update it.
- `connected()` keeps the last clock offset until a new sample arrives, so a countdown does not jump on reconnect.

- [ ] **Step 1: Write failing tests** with a fake socket: join saves the seat; a lost ack → the second emit has the same `clientMsgId`; reconnect → rejoin is sent before other requests; expired login → one refresh, one reconnect; refresh refused → no loop; old snapshot after a newer reveal → ignored; repeated reveal → unchanged; kicked → seat cleared, no rejoin; `useCountdown` with a phone clock 5 min ahead → correct seconds; after a jump in time (sleep) → `done` at once; storage unavailable → joining still works.
- [ ] **Step 2:** `pnpm --filter web exec vitest run test/gameSlice.test.ts test/gameSocket.test.ts test/useCountdown.test.tsx` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm --filter web test && pnpm typecheck` → exit 0.
- [ ] **Step 5:** Commit `feat(web): game state over sockets`.

---

### Task 7: Player flow

**Files:**
- Create: `apps/web/src/pages/PlayPage.tsx`, `apps/web/src/game/{AnswerGrid,Countdown,Leaderboard,Podium,ConnectionBanner}.tsx`, `apps/web/test/PlayPage.test.tsx`
- Modify: `apps/web/src/App.tsx`, `apps/web/src/pages/LandingPage.tsx` (big "Enter game code" field)

Design: load frontend-design before writing UI; reuse the Phase 2 colours and answer shapes. Phone first, one thumb, answer grid fills the screen. All player states of PLAN.md §4.4, with its exact texts. Multi-choice questions select several and then "Send answer"; single and true/false send on tap. `navigator.vibrate` on the result where supported. `Countdown` announces at 10 and 5 s with `aria-live="polite"`. The answer grid locks at once on tap, before the ack, and unlocks if the server refuses for a reason that allows another try.

- [ ] **Step 1: Write failing tests:** landing code → `/play/123456`; unknown code → "No game with code 123456"; locked, nickname taken and rejected messages; join → lobby with own name; options hidden until `startsAt`; tap → one `answer:submit`, also for a double tap; multi select sends the set; "Time's up" at `endsAt`; result with points, rank and streak; late join → "Wait for the next question"; reload with a saved seat → straight back in with the previous answer shown; reconnect banner disables inputs; host gone during REVEAL → "Waiting for the host…"; kicked, rejoin failed and game over screens; game over survives a reload.
- [ ] **Step 2:** `pnpm --filter web exec vitest run test/PlayPage.test.tsx` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm --filter web test && pnpm lint && pnpm build` → exit 0.
- [ ] **Step 5:** Commit `feat(web): player flow`.

---

### Task 8: Host control

**Files:**
- Create: `apps/web/src/pages/HostPage.tsx`, `apps/web/src/pages/useHostQuiz.ts`, `apps/web/test/HostPage.test.tsx`
- Modify: `apps/web/src/App.tsx`, `apps/web/src/pages/{DashboardPage,EditorPage}.tsx`, `apps/web/src/editor/PublishBar.tsx`

A "Host" button on published quizzes, on the dashboard and in the editor (which saves first). It creates one game even on a double click, locked with a ref as in `NewQuizPage`. `HostPage` follows §4.3: code, lock toggle, player chips with kick (grey when disconnected), "Open projector" (new tab), Start; then question, answered count, "Close now", "Next", "End game" (asks first), mini leaderboard; at the end the podium and a link to the dashboard, with the note that results are saved from the next release on. Start is disabled without players. 

- [ ] **Step 1: Write failing tests:** Host creates one game on a synchronous double click; editor saves before hosting, and does not host when saving fails or the quiz became a draft; each control sends its event with the current `qIndex`; a double click on Next sends the same `qIndex` twice, never the following one; kick asks first; reload → same state; unknown game → "Game not found".
- [ ] **Step 2:** `pnpm --filter web exec vitest run test/HostPage.test.tsx` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm test && pnpm lint && pnpm typecheck` → exit 0.
- [ ] **Step 5:** Commit `feat(web): host control`.

---

### Task 9: Projector

**Files:**
- Create: `apps/web/src/pages/ProjectorPage.tsx`, `apps/web/src/game/{QrJoin,DistributionBars}.tsx`, `apps/web/test/ProjectorPage.test.tsx`
- Modify: `apps/web/src/App.tsx`, `apps/web/src/components/RequireAuth.tsx` (`bare` option: no header), `apps/web/package.json` (`qrcode.react`)

Read-only, high contrast, all text ≥ 32 px. Lobby: site address, huge code, QR for `${origin}/play/${code}`, player names. Question with options, countdown and answered count. Reveal with distribution bars and the correct answer marked by an icon as well as colour, then the top 10. Podium.

- [ ] **Step 1: Write failing tests:** QR value and code; options appear at `startsAt`; bars show counts and mark the correct option; top 10 in order; podium; no control buttons and no header; logged out → login page and back.
- [ ] **Step 2:** `pnpm --filter web exec vitest run test/ProjectorPage.test.tsx` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm format:check && pnpm build` → exit 0.
- [ ] **Step 5:** Commit `feat(web): projector view`.

---

### Task 10: Production image, real browsers, docs

**Files:**
- Modify: `DEPLOYMENT.md`, `PLAN.md`; `Dockerfile` only if Step 1 fails

- [ ] **Step 1: Image.** Build it → ≤ 290 MB unpacked (decision 8), starts, `/ready` is ok, stops within 15 s with an active timer job.
- [ ] **Step 2: A whole game in real browsers.** Same setup as Phase 2 (two production replicas behind Caddy, site and API on different HTTPS sites, `SameSite=None`), in Chromium and Firefox: host and projector in two tabs, three phone-sized players, 10 questions with all types. `docker kill` one replica mid-question → the game continues and no score is lost. Reload a phone mid-question; take one offline and back; join late; kick one. `ACCESS_TOKEN_TTL=2s` with a forced host reconnect → still in the game. The logs show players on both replicas. Screenshots of every view and state at 390 px, 1280 px and 1920 px.
- [ ] **Step 3: Load sanity check.** 100 scripted players in one game on this laptop: all answers acked, no errors. This is not the Phase 5 load test, and its numbers go in no README.
- [ ] **Step 4: Docs.** `PLAN.md`: record approved decisions 1–8 in D5, D6, D8, D15 and §3.3; tick the Phase 3 [CLAUDE] items. `DEPLOYMENT.md`: how to check a live game after a deploy (`docker compose logs` filtered by `gameId`), what a deploy during a game does, and that games played before Phase 4 are not saved.
- [ ] **Step 5:** `pnpm format:check` → exit 0. Commit `docs: phase 3 deployment steps and approved amendments`.

---

### After Task 10

- [ ] One whole-branch review by a fresh reviewer on the most capable model; fix what it finds, with a test for each bug.
- [ ] Run the web tests on two CPU cores with six runs in parallel, like the slow CI machine that found the double-click bug → all pass.
- [ ] Report: what was built, test and coverage results, deviations, manual deploy steps.
- [ ] **[ME]** Merge, push, deploy (DEPLOYMENT.md §9.1), then play a game with 3–5 friends on their phones and note every rough edge.

**Phase 3 acceptance (PLAN.md §5):** a full 10-question game with players on both replicas works in production; killing a replica mid-question loses no score; a duplicate submit is scored once (test); an answer 1 ms after `endsAt` is rejected (test).
