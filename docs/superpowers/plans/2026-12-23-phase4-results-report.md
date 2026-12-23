# Phase 4 — Game End, Results, Report Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a game ends, its results are saved exactly once, whatever crashes, and the host can see them, download them as CSV and get them by email.

**Architecture:** The finished game stays in Redis until MongoDB has it. The END transition is itself the record that a save is due, so a sweep on every replica can always find unsaved games; the `persist-game` job is only the fast path. A pure function turns the Redis state into one `GameSession` and its `PlayerResult`s. The results page, CSV and email all read those saved documents through the same code, so they cannot disagree.

**Tech Stack:** Existing stack. Web adds `motion` 15 (D2). The server adds no dependency: Resend is one HTTP call.

**Spec:** `PLAN.md` (D2, D3, D6, D7, D8, D12, D14, §3.2, §4, §5 Phase 4, §6, §7) and `DEPLOYMENT.md` (§5.2, §6b, §9.1, §10.3, §10.6).

## Global Constraints

- Full PLAN.md scope for Phase 4; nothing is cut. Playwright e2e in CI and the load test are Phase 5.
- No call to MongoDB between game creation and game end.
- Running `persist-game` twice, at the same time or after a crash at any step, leaves one `GameSession` and one `PlayerResult` per player.
- Job ids use hyphens: `{gameId}-persist`, `{gameId}-report`. Persist: 8 attempts, exponential 2 s. Report: 5 attempts, exponential 30 s. `removeOnComplete: {age: 86400}`, `removeOnFail: {age: 604800}`.
- Someone else's game answers `NOT_FOUND`, like a missing one.
- Everything works with an empty `RESEND_API_KEY`, and with the API and the site on unrelated domains (`COOKIE_SAMESITE=none`), in Chrome and Firefox.
- No new environment variables. No change to compose, Caddy, `redis.conf` or the Dockerfile. `PROTOCOL_VERSION` stays 1.
- No secrets, email addresses or nicknames in logs at `info` or above.
- Coverage: server ≥ 70% lines, `src/game/**` ≥ 95%.
- One commit per task on `phase4-results-report`. Never push. Stage files by name.

## Decisions to approve

PLAN.md is silent on these, or needs an amendment. Items marked *tested* were tried against real Redis or MongoDB while writing this plan.

1. **D8, a sweep backs up the persist job.** The approved job alone can lose a game in two ways: the replica dies between ending the game and adding the job, or MongoDB is down for longer than the 8 attempts (about 4 minutes). After that, adding the job again does nothing, because the failed job keeps its id (*tested*). So every replica checks each 30 s for games that have ended but are not saved, and starts their job again. It finds them through the `games:active` set that §7 already asks for.
2. **D6, an unsaved finished game stays in Redis for 7 days instead of 6 h**, then 1 h after it is saved, as approved. This covers a long Atlas outage. Memory stays bounded: starting a game needs MongoDB, so no new games pile up meanwhile.
3. **D7, extra fields.** `questionStats[].eligible` (how many players could answer), `PlayerResult.fromQ` (first question of a late joiner), and `responseMs` inside each Redis answer, because a question's start time is overwritten by the next question.
4. **What the numbers mean.** Accuracy = correct answers ÷ players who could answer, so no answer counts as wrong and late joiners are not blamed for earlier questions. Average response time covers all given answers, right or wrong. Hardest question = lowest accuracy; on a tie the slower one, then the earlier one. Kicked players appear nowhere, so a results page can show fewer answers than the projector did.
5. **`status`:** `ended` when every question was played, `aborted` when the host ended early. Questions never asked are not in the statistics. A game ended in the lobby is not saved, because there is nothing to show.
6. **D8, "Resend report" uses its own job id and idempotency key** (`{gameId}-report-{time}`). With the approved fixed key, both BullMQ and Resend would silently ignore it for 24 h. Limit: 5 per host per hour, because the free plan allows 100 emails a day.
7. **Without `RESEND_API_KEY`** the report job logs one line and succeeds, and the results page says "Email reports are not set up on this server" in place of the button. With a key, `EMAIL_FROM` is required, or the server refuses to start (and `deploy.sh` restores the old version). An empty `APP_URL` falls back to the first `CORS_ORIGIN`.
8. **§3.2, `GET /api/games/:id` also answers for a game that is not saved yet:** `{state: 'live' | 'saving'}`, else `{state: 'saved', results}`. The page then shows "Saving results…" and updates itself, even while MongoDB is down. `GET /api/games` returns the latest 100.
9. **The CSV is fetched by the page and then saved, not opened as a link.** With site and API on unrelated domains, Firefox keeps the login cookie separate per site, so a plain link to the API would arrive logged out. A link would also fail once the 15-minute access token has expired.

### Known gaps from Phase 3: is this a good moment?

| Gap | Recommendation |
|---|---|
| Very long questions overflow a 1280×720 projector | **Fix now (Task 10).** Everyone in the room sees it, and this phase edits the projector page anyway. Amends §4.3: text may shrink below 32 px, to no less than 20 px, only when it would not fit otherwise. |
| A failed save is lost if the tab closes after leaving the editor | **Fix now (Task 10).** Small: the browser asks before closing while any quiz has a failed save. |
| Two hosts in two tabs of one browser get mixed up | **Leave it.** Both tabs share one login cookie. It only affects someone using two accounts in one browser, and a separate browser profile avoids it. The server still checks ownership on every request, so nobody sees data without having logged in to it. |
| Safari is untested | **Phase 5, after the domain switch.** Host login cannot work in Safari on the interim domains (D10). Players use no cookies, so ask one friend with an iPhone to join when you test this phase. |

## Review Focus

1. **MongoDB is down when a game ends, for longer than the job's retries** → the game is saved once it is back, and the host sees "Saving results…" until then. Pinned in Tasks 4 and 5.
2. **Nicknames and titles such as `=HYPERLINK(…)`, `<b>`, `a,"b`, `अमित`** → the CSV opens correctly in Excel and runs no formula; the email shows them as text. Pinned in Tasks 5 and 6.
3. **The host opens the results at once, or while the game is running** → a clear state, never "not found". Pinned in Tasks 5 and 8.
4. **The host downloads the CSV after an hour on the page** → the login is renewed and the file arrives. A failed download says so and saves no error text as a file. Pinned in Task 8.
5. **Unusual games:** ended early, nobody answered, everyone kicked, late joiners, 600 players × 50 questions → no `NaN`, no crash, and fast enough. Pinned in Tasks 3 and 5.

---

## File Structure

```
packages/shared/src/results.ts            result types, formatPercent/formatSeconds, resultsFileName
apps/server/src/game/{keys,scripts,gameStore}.ts   + start/end time, responseMs, games:active, finished(), markSaved()
apps/server/src/game/results.ts           pure: finished game → session + player results
apps/server/src/models/{gameSession,playerResult}.ts
apps/server/src/results/saveGame.ts       writes a finished game to MongoDB, idempotent
apps/server/src/results/readResults.ts    saved documents → DTOs; used by REST and email
apps/server/src/results/csv.ts            async generator of CSV lines; used by REST and email
apps/server/src/results/report.ts         saved results → email subject, html, text, attachment
apps/server/src/infra/mailer.ts           Resend over HTTP, or a log line without a key
apps/server/src/jobs/jobs.ts              game-persist and email queues, workers, sweep
apps/server/src/metrics.ts                counters and the /metrics body
apps/server/src/http/routes/games.ts      + list, results, CSV, email-report
apps/web/src/pages/ResultsPage.tsx
apps/web/src/results/{ResultsTable,QuestionStatsChart,PastGames}.tsx, downloadCsv.ts
apps/web/src/game/Podium.tsx              + animation
```

---

### Task 1: Shared result contracts

**Files:**
- Create: `packages/shared/src/results.ts`, `packages/shared/test/results.test.ts`
- Modify: `packages/shared/src/index.ts`

**Interfaces — Produces:**

```ts
type GameStatus = 'ended' | 'aborted';
type QuestionStats = { qIndex: number; eligible: number; answered: number; correct: number;
  avgResponseMs: number | null; distribution: Record<string, number> };
type GameSummaryDto = { id: string; title: string; status: GameStatus; startedAt: string; endedAt: string;
  playerCount: number; questionCount: number };                       // questionCount: questions asked
type ResultRow = { id: string; rank: number; nickname: string; score: number; correctCount: number };
type GameResultsDto = GameSummaryDto & { code: string; totalQuestions: number;
  accuracy: number | null; avgResponseMs: number | null; hardestQIndex: number | null;
  questions: (QuestionStats & { question: Question; accuracy: number | null })[];
  players: ResultRow[]; emailEnabled: boolean };
type GameResultsResponse = { state: 'live' | 'saving' } | { state: 'saved'; results: GameResultsDto };
shareOf(part: number, whole: number): number | null                   // null when whole is 0
formatPercent(share: number | null): string                           // 0.666 → "67%", null → "–"
formatSeconds(ms: number | null): string                              // 4240 → "4.2 s", null → "–"
resultsFileName(code: string, endedAt: string): string                // quizarena-123456-2026-12-27.csv
```

- [ ] **Step 1: Write failing tests** with the values in the comments above, plus: `shareOf(0, 0)` → null; `formatPercent(1)` → "100%"; `formatPercent(0)` → "0%"; `formatPercent(0.996)` → "99%" and `formatPercent(0.004)` → "1%", so that "100%" and "0%" are always literally true; `formatSeconds(0)` → "0.0 s".
- [ ] **Step 2:** `pnpm --filter @quizarena/shared test` → FAIL, module missing.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm --filter @quizarena/shared test && pnpm typecheck` → exit 0.
- [ ] **Step 5:** Commit `feat(shared): game result contracts`.

---

### Task 2: A finished game in Redis

**Files:**
- Modify: `apps/server/src/game/{keys,scripts,gameStore}.ts`, `apps/server/test/gameStore.test.ts`

**Interfaces — Produces**, on `GameStore`:

```ts
GameState += { startedAt: number; endedAt: number; saved: boolean }
type FinishedGame = { state: GameState; quiz: GameQuiz;
  /** Not kicked, best rank first. */
  players: { id: string; nickname: string; fromQ: number; score: number;
    /** One per asked question; null: no answer. */
    answers: ({ optionIds: string[]; correct: boolean; points: number; responseMs: number | null } | null)[] }[] };
finished(gameId: string): Promise<FinishedGame | null>     // null: gone, or not ended
markSaved(gameId: string): Promise<void>                   // saved = 1, all keys expire in 1 h, leaves games:active
activeGames(): Promise<{ running: string[]; unsaved: string[] }>   // forgets members whose keys have expired
keys.ts: ACTIVE_GAMES = 'games:active'; UNSAVED_TTL_SEC = 7 * 86_400; SAVED_TTL_SEC = 3600
```

Rules the signatures do not show:
- `startedAt` is set by ASK when it leaves the lobby, `endedAt` by END, both with Redis time. SUBMIT stores `responseMs = at - startsAt`. An answer written by the previous version has none → `null`.
- `create` adds to `games:active` after its transaction, and `finish` adds again before END, so a game created by the previous version is covered too. In that order a crash can leave a member without a game, which `activeGames` forgets, but never an ended game that nobody can find.
- `activeGames` must not forget a game whose `create` is still running; the order above guarantees it.
- END gives every key `UNSAVED_TTL_SEC`; the room code still gets 1 h.
- `markSaved` is a script that does nothing when the state key is gone: a plain `HSET` would create a key that never expires.

- [ ] **Step 1: Write failing tests:** `responseMs` is exact at `startsAt + 1234`; `startedAt` and `endedAt` survive later questions; `finished` returns null while running, then players by rank with a late joiner's `fromQ`, `null` for a missing answer, and without kicked players; an answer without `responseMs` → null; an ended game is in `unsaved` and has a TTL of about 7 days on every key; after `markSaved` it is in neither list, every key has a TTL of at most 1 h, and `playerSnapshot` still shows the podium; `markSaved` on a missing game creates no key; an expired game is forgotten.
- [ ] **Step 2:** `pnpm --filter server exec vitest run test/gameStore.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command, then `pnpm --filter server test` → PASS, `src/game` ≥ 95%.
- [ ] **Step 5:** Commit `feat(server): keep finished games until they are saved`.

---

### Task 3: Analytics, and saving exactly once

**Files:**
- Create: `apps/server/src/game/results.ts`, `apps/server/src/models/{gameSession,playerResult}.ts`, `apps/server/src/results/saveGame.ts`, `apps/server/test/{results,saveGame}.test.ts`

**Interfaces:**
- Consumes: `FinishedGame`, `QuestionStats`, `GameStore.finished/markSaved`.
- Produces:

```ts
buildResults(game: FinishedGame): { session: GameSession; players: PlayerResultDoc[] }    // pure
createSaveGame(deps: { store: GameStore; logger: Logger;
  /** Runs after the data is in MongoDB and before the game counts as saved. */
  onSaved: (gameId: string) => Promise<void> }): (gameId: string) => Promise<void>
GameSessionModel, PlayerResultModel    // D7, plus decision 3; indexes {hostId:1, endedAt:-1} and {gameId:1, rank:1}
```

Order inside `saveGame`, which makes a crash at any step harmless: `PlayerResult.insertMany` → `GameSession` upsert with `$setOnInsert` → `onSaved` → `markSaved`. A `GameSession` therefore exists only when its players are complete. Skip a game without asked questions (decision 5), but still mark it saved. When Redis no longer has the game, return quietly if a session exists, else log an error. `insertMany` uses `ordered: false` and `throwOnValidationError: true`, because otherwise Mongoose drops invalid documents silently (*tested*). Only error code 11000 is ignored, and only if every write error has it.

- [ ] **Step 1: Write failing tests.**
  - `buildResults`: a 3-question game with 4 players, among them a late joiner and one who misses an answer, checked against totals worked out by hand; each player's points add up to `finalScore`; both tie rules for the hardest question; nobody answered → `avgResponseMs` null and accuracy 0; everyone kicked → 0 players and nulls; ended early → `aborted`, only asked questions; no `NaN` anywhere.
  - `saveGame` on real Redis and MongoDB: run twice → identical documents and counts; 5 at the same time → the same; **for each of the four steps, fail right after it, then run again → complete, no duplicates, `onSaved` called**; half of the players already inserted → completed; an error other than 11000 is thrown and the game stays unsaved; a later edit of the quiz does not change `quizSnapshot`; 600 players × 50 questions is saved in under 5 s.
- [ ] **Step 2:** `pnpm --filter server exec vitest run test/results.test.ts test/saveGame.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(server): save finished games exactly once`.

---

### Task 4: The persist job, the sweep, and dying replicas

**Files:**
- Create: `apps/server/src/jobs/jobs.ts`, `apps/server/test/{jobs,persistTwoInstances}.test.ts`
- Modify: `apps/server/src/backend.ts`, `apps/server/src/game/gameService.ts`, `apps/server/test/helpers/startInstance.ts`, `apps/server/test/gameService.test.ts`

**Interfaces:**
- Consumes: `createSaveGame`, `GameStore.activeGames`.
- Produces:

```ts
createJobs(deps: { redis: Redis; logger: Logger; prefix?: string;
  saveGame: (gameId: string) => Promise<void>; unsaved: () => Promise<string[]>;
  sweepEveryMs?: number;                                            // 30_000
  lockMs?: number }): Jobs                                          // 10_000: takeover time after a crash
type Jobs = { persist(gameId: string): Promise<void>; sweep(): Promise<void>;
  close(opts?: { force?: boolean }): Promise<void> };
createGameService deps += { gameEnded: (gameId: string) => Promise<void> }
createBackend deps += { saveGame?: (gameId: string) => Promise<void> }     // tests without MongoDB
```

- `persist` replaces a job that is `failed` or `completed` and leaves any other alone. Only the sweep and a fresh END call it, both for unsaved games.
- The service calls `gameEnded` whenever `next` or `end` leaves the game in ENDED. A failure there is logged and does not hold up the podium, because the sweep follows.
- The sweep runs at start and then every `sweepEveryMs`, never twice at once, and never throws.
- Shutdown: `timers` and `jobs` close together. A running save gets at most 5 s, then the other replica takes it over; the 15 s limit of `index.ts` stays.

- [ ] **Step 1: Write failing tests.**
  - `jobs`: `persist` twice → one run; `saveGame` fails twice, then works → saved; after all attempts have failed, `sweep` starts it again; two replicas sweeping at once → one save; `close` returns within 5 s while a save hangs.
  - Two instances with real MongoDB: a full game → one session and all players; **game ended in Redis but the replica died before adding the job → the other one saves it**; **`kill()` the replica in the middle of a save → the other one finishes it**; MongoDB refuses for longer than all attempts (short backoff in the test) → saved after it recovers; graceful `close()` during a save → saved.
  - `gameService`: `gameEnded` fails → `game:ended` is still sent.
- [ ] **Step 2:** `pnpm --filter server exec vitest run test/jobs.test.ts test/persistTwoInstances.test.ts test/gameService.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command 10 times in a row → 10 × PASS; `pnpm --filter server test` → exit 0.
- [ ] **Step 5:** Commit `feat(server): persist-game job that survives crashes and outages`.

---

### Task 5: Results over REST, and the CSV

**Files:**
- Create: `apps/server/src/results/{readResults,csv}.ts`, `apps/server/test/{results.api,csv}.test.ts`
- Modify: `apps/server/src/http/routes/games.ts`, `apps/server/src/http/api.ts`, `apps/server/test/helpers/testApi.ts`

**Interfaces — Produces:**

```ts
listGames(hostId: string): Promise<GameSummaryDto[]>                       // newest first, at most 100
readResults(gameId: string, hostId: string): Promise<Omit<GameResultsDto, 'emailEnabled'> | null>
csvLines(gameId: string, questions: Question[]): AsyncGenerator<string>    // cursor over PlayerResult by rank
```

- `GET /api/games/:id` asks Redis first. A game of this host that is there and not `saved` answers `live` or `saving` without touching MongoDB. Otherwise MongoDB, else 404. An id that is no ObjectId → 404.
- `GET /api/games/:id/results.csv`: `text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="…"` from `resultsFileName`. An error halfway breaks the connection, so the browser reports a failure instead of saving half a file.
- CSV: UTF-8 with BOM (Excel needs it for Hindi), CRLF, RFC 4180 quoting. A text cell starting with `=`, `+`, `-`, `@`, tab or CR gets a leading `'`. Columns: `Rank, Nickname, Score, Correct answers, Answered, Average response (s)`, then per question `Q1 answer, Q1 result, Q1 points, Q1 time (s)`; several chosen options are joined with `; `; result is `right`, `wrong`, `no answer` or `not joined yet`. Seconds have 3 decimals.

- [ ] **Step 1: Write failing tests:** list order, limit, and only own games; results of a saved game equal the Task 3 fixture; `live`, `saving` with MongoDB disconnected, `saved`; someone else's game → 404 on all three routes, in every state; logged out → 401; the CSV parsed back gives the same scores, ranks and correct counts as `GET /api/games/:id`; the nicknames of Review Focus 2; a cursor error halfway → the client sees an aborted response; 600 players × 50 questions arrives in several chunks.
- [ ] **Step 2:** `pnpm --filter server exec vitest run test/results.api.test.ts test/csv.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(server): past games, results and CSV endpoints`.

---

### Task 6: The email report

**Files:**
- Create: `apps/server/src/infra/mailer.ts`, `apps/server/src/results/report.ts`, `apps/server/test/{mailer,report}.test.ts`
- Modify: `apps/server/src/config.ts`, `apps/server/src/jobs/jobs.ts`, `apps/server/src/backend.ts`, `apps/server/src/http/{api,routes/games}.ts`, `apps/server/.env.example`, `apps/server/test/{config,jobs,results.api}.test.ts`

**Interfaces — Produces:**

```ts
type Mail = { to: string; subject: string; html: string; text: string;
  attachments: { filename: string; content: Buffer }[]; idempotencyKey: string };
type Mailer = { enabled: boolean; send(mail: Mail): Promise<void> };
class PermanentMailError extends Error {}
createMailer(config: Pick<Config, 'resendApiKey' | 'emailFrom'>, logger: Logger, opts?: { baseUrl?: string }): Mailer
buildReport(results: Omit<GameResultsDto, 'emailEnabled'>, appUrl: string): Pick<Mail, 'subject' | 'html' | 'text'>
createSendReport(deps: { mailer: Mailer; appUrl: string; logger: Logger }):
  (job: { gameId: string; key: string }) => Promise<void>
Jobs += { report(gameId: string, opts?: { again: true }): Promise<void> }
Config += { resendApiKey?: string; emailFrom?: string; appUrl: string }
```

- `POST https://api.resend.com/emails` with `Idempotency-Key`, 10 s timeout. Retry: network errors, 5xx, 429, and 409 `concurrent_idempotent_requests` or `resource_locked`. 409 `invalid_idempotent_request` means that this report was already sent → success. Any other 4xx → `PermanentMailError`, which the worker turns into BullMQ's `UnrecoverableError`.
- The mail for one key is always byte-for-byte the same: only saved data, no current time.
- `onSaved` = `jobs.report(gameId)`: key `report-{gameId}`, id `{gameId}-report`. `again`: `{gameId}-report-{Date.now()}`, same suffix in the key. The email worker sends at most 2 per second.
- Content (D14): title, date in UTC, players, overall accuracy and average time, hardest question, top 10, a table with accuracy and average time per question, link to `${appUrl}/games/{id}`, CSV attached. Everything from users is HTML-escaped; line breaks are removed from the subject.
- `POST /api/games/:id/email-report` → 202 `{}`; 404 unless saved and own; 409 `CONFLICT` "Email reports are not set up on this server" without a key; 429 after 5 per hour and host.

- [ ] **Step 1: Write failing tests:** against a local HTTP server, the exact request and each status above; without a key nothing is sent and the log line has no address; `<script>` and `<b>` in title, nickname and question arrive escaped; the numbers in the email equal `GET /api/games/:id`; building twice → identical; a replica that dies after sending → the retry carries the same key; resend → a second mail with another key; all endpoint statuses; config: a key without `EMAIL_FROM` is refused, `APP_URL` falls back, trailing slash removed.
- [ ] **Step 2:** `pnpm --filter server exec vitest run test/mailer.test.ts test/report.test.ts test/config.test.ts test/jobs.test.ts test/results.api.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command → PASS; `pnpm --filter server test` → exit 0.
- [ ] **Step 5:** Commit `feat(server): email report through resend`.

---

### Task 7: `/metrics`

**Files:**
- Create: `apps/server/src/metrics.ts`, `apps/server/test/metrics.test.ts`
- Modify: `apps/server/src/http/app.ts`, `apps/server/src/backend.ts`, `apps/server/src/socket/{server,handlers/player}.ts`, `apps/server/src/game/timers.ts` and `apps/server/src/jobs/jobs.ts` (`counts()`)

**Interfaces — Produces** the body of `GET /metrics`:

```ts
{ instance: string; version: string; uptimeSec: number;
  sockets: { play: number; host: number };                    // on this replica
  eventLoopLagP99Ms: number;                                  // since the previous request to this replica
  heapUsedMb: number; rssMb: number;
  answers: { accepted: number; duplicate: number; rejected: Record<string, number> };   // since start, this replica
  games: { running: number; unsaved: number } | null;         // shared; null: Redis did not answer within 2 s
  queues: Record<'game-timers' | 'game-persist' | 'email',
    { waiting: number; active: number; delayed: number; failed: number }> | null }
```

`Authorization: Bearer $METRICS_TOKEN`, compared in constant time; anything else → 401. Answers refused by the rate limit count as rejected.

- [ ] **Step 1: Write failing tests:** 401 without, with a wrong and with a shorter token; body after a game with one accepted, one duplicate and one late answer; connected sockets per namespace; a failed job shows up in `failed`; Redis down → 200 with nulls within 3 s; the token is not in the request log.
- [ ] **Step 2:** `pnpm --filter server exec vitest run test/metrics.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(server): metrics endpoint`.

---

### Task 8: Results page and past games

**Files:**
- Create: `apps/web/src/pages/ResultsPage.tsx`, `apps/web/src/results/{ResultsTable,QuestionStatsChart,PastGames}.tsx`, `apps/web/src/results/downloadCsv.ts`, `apps/web/test/ResultsPage.test.tsx`
- Modify: `apps/web/src/api/api.ts`, `apps/web/src/App.tsx` (`/games/:gameId`), `apps/web/src/pages/{DashboardPage,HostPage}.tsx`, `apps/web/test/{dashboard,HostPage}.test.tsx`, `apps/web/test/helpers/render.tsx`

Load frontend-design before writing UI and dataviz before the chart; reuse the existing colours and answer shapes.

- Endpoints: `listGames` (tag `Game`, fetched again on every visit), `getResults` (polls every 2 s until `saved`), `downloadResults`, `sendReport`. The download goes through `baseQueryWithRefresh` (decision 9), and the file itself never enters the store.
- Results page: title, date, players, accuracy, average time; hardest question with its text; one SVG bar per question for accuracy, with its number as text, and the answer distribution on request; table of all players with rank, score and correct answers; "Download CSV"; "Email me the report", or the sentence of decision 7.
- `live` → "This game is still running" with a link to its control page. `saving` → "Saving results…", and after 15 s "This takes longer than usual. The results are safe and will appear here."
- Dashboard: "Past games" under the quizzes: title, date, players, link; "Ended early" for `aborted`. If only one of the two lists fails, the other still shows.
- Host end screen: the "Results are not saved yet" note goes; a "See results" link comes, next to "Go to your quizzes".

- [ ] **Step 1: Write failing tests:** all texts and numbers from a fixture; `saving` → `saved` without a reload; `live`; unknown game → "Game not found"; an aborted game; nobody answered → "–" and never `NaN`; the CSV after a 401 with a working refresh → one file with the right name; a failed download → message, no file; a double click on the email button → one request, then "Report is on its way"; 429 and 409 messages; the button is missing when email is off; dashboard with past games, without any, and with a failing list; the host end screen links to `/games/{id}` and the old note is gone.
- [ ] **Step 2:** `pnpm --filter web exec vitest run test/ResultsPage.test.tsx test/dashboard.test.tsx test/HostPage.test.tsx` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm --filter web test && pnpm lint && pnpm build` → exit 0.
- [ ] **Step 5:** Commit `feat(web): results page and past games`.

---

### Task 9: Podium animation

**Files:**
- Modify: `apps/web/src/game/{Podium,PlayerGame}.tsx`, `apps/web/package.json` (`motion`), `apps/web/test/{PlayPage,ProjectorPage}.test.tsx`

Third place rises first, then second, then first, about 2.5 s in all, with names and scores following their step. Use `LazyMotion` with `m` and `domAnimation` to keep the download small, and `MotionConfig reducedMotion="user"`. Phones show "Rank 1 of 8" only when the podium is complete, so that they do not spoil the big screen. Screen readers get everything at once, as now.

- [ ] **Step 1: Write failing tests:** names are in the DOM at once, in rank order; the own rank appears after the podium; with `prefers-reduced-motion` everything is there immediately; one, two and no players.
- [ ] **Step 2:** `pnpm --filter web exec vitest run test/PlayPage.test.tsx test/ProjectorPage.test.tsx` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm --filter web test && pnpm build` → exit 0; note the change in bundle size.
- [ ] **Step 5:** Commit `feat(web): podium animation`.

---

### Task 10: Two known gaps (only if approved above)

**Files:**
- Create: `apps/web/src/game/FitText.tsx`
- Modify: `apps/web/src/pages/ProjectorPage.tsx`, `apps/web/src/editor/saveQueue.ts`, `apps/web/test/{ProjectorPage,EditorPage}.test.tsx`

- `FitText` wraps the question and reveal screens. It lowers the font size in 5% steps while the content is taller than the window, down to 20 px, and measures again on resize.
- `saveQueue` remembers quizzes whose last save failed, and asks before the tab closes while there are any. A later successful save, or deleting the quiz, clears it.

- [ ] **Step 1: Write failing tests:** leave the editor with a failing save → `beforeunload` is prevented on the dashboard; not after a later successful save; not after logging out. `FitText` with stubbed heights stops at the first size that fits, and at 20 px.
- [ ] **Step 2:** `pnpm --filter web exec vitest run test/ProjectorPage.test.tsx test/EditorPage.test.tsx` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command → PASS. In real Chromium at 1280×720: a 300-character question with four 120-character options → `scrollHeight <= innerHeight`, for question and reveal.
- [ ] **Step 5:** Commit `fix(web): long questions fit the projector, failed saves warn before closing`.

---

### Task 11: Production image, real browsers, docs

**Files:**
- Modify: `DEPLOYMENT.md`, `PLAN.md`

- [ ] **Step 1: Image.** Build it → starts with an empty `RESEND_API_KEY`, `/ready` is ok, stops within 15 s during a save, and is no more than 1 MB larger than one built from `main`.
- [ ] **Step 2: A whole game in real browsers**, Chromium and Firefox: two production containers behind Caddy, site and API on different HTTPS sites, `SameSite=None`, empty `RESEND_API_KEY`. Host and projector in two tabs, three phone-sized players, all question types, one late joiner, one kicked. Then results page, CSV download and dashboard. Compare every score on the podium, the results page and in the CSV.
- [ ] **Step 3: Break it.** (a) `docker kill` the replica that ends the game, right at the end → saved once. (b) Stop MongoDB, end a game, see "Saving results…", wait until the job's last attempt has failed (about 6 min), start MongoDB → saved, and the page updates itself. (c) `docker kill` both replicas at the end, start them again → saved.
- [ ] **Step 4: Slow CI.** Web tests on 2 cores, 6 runs in parallel → all pass. `pnpm test && pnpm typecheck && pnpm lint && pnpm format:check && pnpm build` → exit 0.
- [ ] **Step 5: Docs.** `PLAN.md`: approved decisions in D6, D7, D8, §3.2, §4.3 and §7; tick the Phase 3 [ME] item and the Phase 4 [CLAUDE] items. `DEPLOYMENT.md`: §9.1 loses "Results are not saved before Phase 4" and gains a check of the results after a game; §6b how to use Resend before owning a domain (`EMAIL_FROM=QuizArena <onboarding@resend.dev>`, which only reaches your own Resend address), and that a key needs `EMAIL_FROM`; §10.3 what each metric means and how to ask one particular replica; §10.6 `unsaved: 0` next to `failed: 0`; §12 what to do about unsaved games.
- [ ] **Step 6:** `pnpm format:check` → exit 0. Commit `docs: phase 4 deployment steps and approved amendments`.

---

### After Task 11

- [ ] One whole-branch review by a fresh reviewer on the most capable model; fix what it finds, with a test for each bug. Repeat Steps 2 and 4 of Task 11 if the fixes touch them.
- [ ] Report: what was built, test and coverage results, deviations, manual deploy steps.
- [ ] **[ME]** Merge, push, deploy (DEPLOYMENT.md §9.1), run a game, download the CSV. Receiving the email needs a Resend account and key (§6b).

**Phase 4 acceptance (PLAN.md §5):** after a game, results page, CSV and email all match; running the persist job again does not duplicate data (test).

**Cannot be verified here:** delivery by the real Resend, because there is no account yet. It is tested against a local server that behaves as Resend's documentation says.
