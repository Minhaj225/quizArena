# Phase 5 — Prove It and Ship Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Measured, checkable proof that one 500-player game works on two replicas, a browser test of a full game in CI, and a README that shows both.

**Architecture:** `loadtest/run.ts` is the scripted host: it creates the game over REST, starts Artillery 2 with N players, runs the questions, and computes the metrics from raw samples. `loadtest/verify.ts` compares what the clients saw with what Redis stored, which it reads through a server container. `e2e/` drives the built server and the built web app with four browser contexts.

**Tech Stack:** Existing stack, plus Playwright 1.66, `@axe-core/playwright` 4.14, Artillery 2.0.34 (through a pinned `pnpm dlx`), `tsx`.

**Spec:** `PLAN.md` (§4.4, §5 Phase 5, D10, D16, D17, §6, §9, §10) and `DEPLOYMENT.md` (§5, §6b, §8, §9.1, §10.2, §11, §12).

## Global Constraints

- Node 24, pnpm 10.34.10, TypeScript 6.0.x. No change to `PROTOCOL_VERSION`, the game rules, or the production compose file, Caddyfile and Dockerfile.
- Command names: `pnpm run game:500`, `pnpm run game:100`, `pnpm run verify -- --game <gameId>`, run in `loadtest/`.
- Metrics exactly as D17: answer-ack p95; reveal fan-out p95 (`revealAt` → receipt of `leaderboard:update`, clock-sync corrected); question broadcast skew (max − min receive time of one `question:show` over all players).
- No invented, estimated or rounded-up numbers. Production numbers, user counts and quotes stay marked `⟨fill in⟩`.
- Never touch AWS, production, or GitHub. Never touch `quizarena-dev-*`; test stacks are called `quizarena-loadtest` and `quizarena-p5-*` and are removed afterwards.
- No secrets in the repo. The app works with an empty `RESEND_API_KEY`.
- A flaky test is a bug: `retries: 0` in Playwright.
- One commit per task on `phase5-prove-and-ship`, files staged by name.

## Decisions (approved 2026-12-29)

Items marked *tested* were tried while writing this plan.

1. **D17, no `artillery-engine-socketio-v3`; plain Artillery 2 with a processor function.** The approved engine is deprecated on npm and installs Artillery 1.7.9 (*tested*). Its fixed list of steps also cannot say "when the question arrives, answer after 1–8 s". Artillery 2 calls our function once per player, and the function uses the same `socket.io-client` as the app. 500 sockets ran in one process, so there is one clock (*tested*).
2. **Artillery is fetched with `pnpm dlx artillery@2.0.34`, not installed.** It is 428 MB (*tested*), and as a dependency every Vercel build, CI run and image build would download it.
3. **Percentiles come from the raw samples.** Artillery's own percentiles are approximate: it reported a median of 5944.6 ms where the lowest value was 6000.3 (*tested*). Its JSON report is still kept.
4. **The verifier reads Redis through a container:** `docker compose exec -T server-1 node -`, over your existing `ssh quizarena` for production (*tested* with the image). No new endpoint, no open port, no password on the laptop. It only reads, and leaves out the token hashes. It works for 1 hour after the game is saved.
5. **`endsAt` comes from the clients' recording.** Redis keeps only the current question's `endsAt`; the next question overwrites it. The host records every `question:show`, and the verifier checks that recording against Redis (`receivedAt − responseMs = startsAt`), so the two must agree.
6. **One extra client, the "latecomer", answers just after `endsAt` on every question** and must be refused. Without it, "zero late answers" would be true only because nobody tried. It also makes each question run its full time, so the BullMQ timers are tested under load. It is counted apart from the 500.
7. **The bypass token travels in the socket handshake `auth`, not in a header,** because Caddy logs request headers. It lifts only the join limit per IP. Off when empty; the server refuses to start with one shorter than 16 characters, compares in constant time, and logs a warning at start while it is set.
8. **`ORIGIN` is a new setting for the load test** (`https://quizarena.minhajps.dev`): the API refuses a login without the site's origin. DEPLOYMENT.md §11.2 changes accordingly.
9. **E2E is its own CI job,** parallel to `check`, on Chromium with one server. Playing across two replicas is already covered by the integration tests and the load test. `release` waits for the whole CI workflow, so a red e2e also stops the image.
10. **`COOKIE_SAMESITE=lax` becomes the default in `infra/.env.production.example`,** with a comment for sslip.io. Your server's `.env` is not affected.

### Deferred from Phase 4

| Gap | Recommendation |
|---|---|
| Reloading "Saving results…" while MongoDB is down shows a general error | **Leave.** It needs an Atlas outage and a reload within the same minutes. The results are safe, and "Try again" works once Atlas is back. |
| Both replicas down when the results are opened → "Try again" by hand | **Leave.** That means the whole API is down, and the button is the honest answer. |

Both touch the login check that every host page uses. I would not change that the night before the real session. The README names them under limitations.

### Confirmed

All 10 decisions approved 2026-12-29. PLAN.md §5, Phase 1, first line (MFA, region, budgets, Free Tier alerts) is done, so Task 7 ticks it.

## Review Focus

1. **A connection drops between sending an answer and its ack** (the replica restart) → the player rejoins and repeats the same request, the answer counts once, and its latency includes the wait. Pinned in Task 2.
2. **Fewer players get in than asked for, or `BYPASS_TOKEN` is wrong** → the run says so clearly and exits with an error, never a good-looking table. Pinned in Task 2.
3. **`verify` for the wrong game, the wrong server, or after an hour** → "nothing to check" and an error, never a pass. Pinned in Task 3.
4. **Ctrl+C during a run** → the host ends the game, so it does not stay open on the server. Pinned in Task 2.
5. **`RATE_LIMIT_BYPASS_TOKEN` empty, and a client that sends an empty or wrong one** → the normal limit applies. Pinned in Task 1.

---

## File Structure

```
apps/server/src/secret.ts                sameSecret(), moved out of http/app.ts
apps/server/src/{config,index}.ts        RATE_LIMIT_BYPASS_TOKEN
apps/server/src/socket/{server,handlers/player}.ts   skip the join limit
loadtest/package.json, tsconfig.json     workspace package without Artillery
loadtest/scenario.yml                    phases; one call of play() per player
loadtest/src/player.ts                   one player: join, sync, answer, rejoin, record
loadtest/src/processor.ts                Artillery entry point
loadtest/src/host.ts                     REST login, quiz, game; host socket; latecomer
loadtest/src/metrics.ts                  pure: raw records → summary
loadtest/src/check.ts                    pure: recording + Redis dump → list of problems
loadtest/{run,verify,stats}.ts           commands
loadtest/dump.mjs                        runs inside a server container, prints one game as JSON
loadtest/{docker-compose.local.yml,local.sh}   two production containers behind Caddy on :8080
loadtest/README.md
docs/load-test/                          published summaries and Artillery reports
e2e/{package.json,tsconfig.json,playwright.config.ts}, e2e/tests/game.spec.ts, e2e/tests/helpers.ts
.github/workflows/ci.yml                 + job e2e
README.md, docs/images/*.png
```

---

### Task 1: Rate-limit bypass

**Files:**
- Create: `apps/server/src/secret.ts`
- Modify: `apps/server/src/{config,index}.ts`, `apps/server/src/http/app.ts`, `apps/server/src/socket/{server,handlers/player}.ts`, `packages/shared/src/protocol.ts`, `apps/server/test/helpers/{startInstance,gameClient}.ts`
- Test: `apps/server/test/{config,gameSocket}.test.ts`

**Interfaces — Produces:**

```ts
sameSecret(a: string, b: string): boolean
Config += { rateLimitBypassToken: string | undefined }
HandshakeAuthSchema = z.object({ v: z.number().int(), bypass: z.string().max(200).optional() })
registerPlayer deps += { skipJoinLimit: boolean }
```

- [ ] **Step 1: Write failing tests.** Config: empty → `undefined`; 15 characters → `ConfigError` naming the variable; 16 → accepted. Socket, 61 joins from one IP in each case: right token → no `RATE_LIMITED`; wrong token, empty token, and any token on a server without one → exactly one `RATE_LIMITED`. With the right token, the sixth answer within a second is still refused.
- [ ] **Step 2:** `pnpm --filter server exec vitest run test/config.test.ts test/gameSocket.test.ts` → FAIL.
- [ ] **Step 3:** Implement. `index.ts` logs `RATE_LIMIT_BYPASS_TOKEN is set: joins are not limited` at `warn`, without the value.
- [ ] **Step 4:** Same command, then `pnpm --filter server test` → PASS.
- [ ] **Step 5:** Commit `feat(server): token that lifts the join limit during a load test`.

---

### Task 2: The load test

**Files:**
- Create: `loadtest/` as above except `verify.ts`, `check.ts`, `dump.mjs`, `local.sh`, `docker-compose.local.yml`; `loadtest/test/{metrics,game}.test.ts`
- Modify: `pnpm-workspace.yaml`, `pnpm-lock.yaml`

**Interfaces — Produces:**

```ts
type PlayerRecord = { nickname: string; playerId: string | null; joinError: string | null;
  rttMs: number; offsetMs: number; disconnects: number; finalScore: number | null; ended: boolean;
  shows: { qIndex: number; at: number }[];                          // Date.now() on receipt
  leaderboards: { qIndex: number; revealAt: number; at: number }[]; // at: local time
  answers: { qIndex: number; ackMs: number | null; code: 'OK' | 'DUPLICATE' | ErrorCode | 'TIMEOUT' }[] };
type Recording = { gameId: string; target: string; startedAt: string; requested: number;
  questions: { qIndex: number; startsAt: number; endsAt: number; revealAt: number }[];
  latecomer: { qIndex: number; code: string }[];
  saved: { id: string; score: number }[];                           // from GET /api/games/:id
  loaderLagP99Ms: number; players: PlayerRecord[] };
summarise(recording: Recording): Summary     // joined/requested, ackMs {p50,p95,p99,max,n}, fanOutMs {…},
                                             // skewMs {perQuestion[], median, max}, errors by code, disconnects
percentile(sorted: number[], p: number): number     // nearest rank: always a value that was measured
```

- Scenario: players arrive at 20 per second (500 in 25 s, 100 in 5 s). Ten questions, 10 s each. Every player picks a random option at `startsAt` + a random 1–8 s. The host waits until everyone is in, pauses 3 s after each reveal, and prints `question N shown`. One run takes about 3½ minutes.
- A player syncs its clock with five `time:sync` samples and `bestOffset()`, as the app does. An ack that does not come within 5 s, or a dropped connection, is repeated with the same `clientMsgId` after `player:rejoin`; `ackMs` counts from the first attempt.
- `run.ts`: settings `TARGET`, `ORIGIN`, `BYPASS_TOKEN`, `HOST_EMAIL`, `HOST_PASSWORD`; `--players`, `--questions`. It tries one join first and stops if the bypass is refused. Files: `results/<date>-<local|prod>-<players>.{summary,recording,artillery}.json`. Exit code 1 if anyone could not join, did not reach the end, or got an error other than the latecomer's `WINDOW_CLOSED`.
- `loaderLagP99Ms` is printed with the results: a busy laptop makes the skew look worse than it is, never better.
- `stats.ts [--ssh quizarena]` samples `docker stats` every 2 s and prints the peak CPU and memory per container on Ctrl+C.

- [ ] **Step 1: Write failing tests.** `percentile`: 1…100 → p50 = 50, p95 = 95, p99 = 99; one value; none → `NaN` is never printed. `summarise` on a hand-made recording of 3 players × 2 questions: every number worked out by hand; an offset of +500 ms does not change the fan-out; a player who never got a `question:show` is reported as missing, not left out. `game.test.ts` against two in-process replicas (`startInstance`): 8 players × 2 questions → all end, latecomer refused twice; **killing a replica while answers are on their way → every answer once, all scores equal the server's**; wrong bypass → clear error; SIGINT → the game is `ENDED`.
- [ ] **Step 2:** `pnpm --filter loadtest test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command 10 times → 10 × PASS; `pnpm lint && pnpm typecheck` → exit 0.
- [ ] **Step 5:** Commit `feat(loadtest): scripted host and players on artillery 2`.

---

### Task 3: Local production stack and the verifier

**Files:**
- Create: `loadtest/{verify.ts,dump.mjs,local.sh,docker-compose.local.yml}`, `loadtest/src/check.ts`, `loadtest/test/check.test.ts`, `loadtest/README.md`

**Interfaces — Produces:**

```ts
type Dump = { state: { phase: string; qIndex: number }; players: { id: string; kicked: boolean; total: number }[];
  answers: { qIndex: number; playerId: string; receivedAt: number; responseMs: number; points: number }[];
  board: { id: string; score: number }[] };
check(recording: Recording, dump: Dump): string[]        // problems; empty = passed
verify --game <id> [--ssh quizarena]                     // default: the local stack
local.sh up | down | restart server-1
```

- `check` finds: the game has not ended; a stored `receivedAt` after that question's `endsAt` or `revealAt`; an answer whose `startsAt` differs from the recording; a score that is not the sum of its stored points; an acked answer that is not stored, or a stored one the client never sent; a final score on a phone, in Redis or in MongoDB that differs from the others; a player who is missing. An empty dump or a game without answers is a problem, not a pass.
- `local.sh up` builds `quizarena-server:loadtest`, writes `loadtest/.env.local` with fresh random secrets (ignored by git), and starts the unchanged `infra/docker-compose.prod.yml` plus an override: HTTP on `127.0.0.1:8080`, a `mongo` container, the local image. Memory limits, Caddyfile and `redis.conf` stay as in production.

- [ ] **Step 1: Write failing tests:** a clean game → `[]`; then for each problem above, change exactly that one value → exactly that one message. `receivedAt = endsAt` passes, `endsAt + 1` does not.
- [ ] **Step 2:** `pnpm --filter loadtest exec vitest run test/check.test.ts` → FAIL.
- [ ] **Step 3:** Implement. `dump.mjs` gets the game id as an argument, checked against `/^[a-f0-9]{24}$/` before it goes anywhere near `ssh`.
- [ ] **Step 4:** Tests → PASS. `./local.sh up`, a run with `--players 20 --questions 2`, `verify` → passes; `verify` with an unknown id → exit 1. ShellCheck on `local.sh`.
- [ ] **Step 5:** Commit `feat(loadtest): local production stack and post-game verifier`.

---

### Task 4: Measure

**Files:**
- Create: `docs/load-test/2026-12-29-local-{500,100-restart}.{summary,artillery}.json`

- [ ] **Step 1:** `pnpm run game:500` on the local stack with `pnpm run stats` beside it, then `verify` → passes. If something breaks, find the cause (superpowers:systematic-debugging) before measuring again.
- [ ] **Step 2:** `pnpm run game:100`; at `question 3 shown`, `./local.sh restart server-1`; then `verify` → passes, with at least one disconnect in the summary (otherwise the test proved nothing).
- [ ] **Step 3:** Keep the numbers, the machine (CPU, RAM, x86), image, date and commit for the README. `./local.sh down`; `docker ps -a` shows nothing of ours.
- [ ] **Step 4:** Commit `docs: measured local load test`.

---

### Task 5: Playwright e2e with axe

**Files:**
- Create: `e2e/` as above
- Modify: `.github/workflows/ci.yml`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `eslint.config.js` if needed, and `apps/web/src/**` where axe finds real problems

**Interfaces:**
- Playwright starts the built server and a web build made for it. `E2E_API_PORT` (3100), `E2E_WEB_PORT` (4173), `REDIS_URL` and `MONGODB_URI` come from the environment, so several runs fit side by side.
- `checkA11y(page: Page, view: string)`: axe with `wcag2a, wcag2aa, wcag21a, wcag21aa`, waits for animations to finish, no exceptions list.

- [ ] **Step 1: Write the test.** Contexts: host, projector (same login), two phones (Pixel 7). Register → quiz with a single, a multi and a true/false question → publish → host → the projector shows the code and a QR code → both join by code → start → both answer → reveal shows the right answer and the distribution → one phone reloads mid-game and keeps its score → last question → podium on all four, in the right order → results page: both players, scores equal to the phones; the CSV downloads with the same scores; "Email reports are not set up on this server". `checkA11y` on start page, register, dashboard, editor, host lobby, host question, projector lobby, question and reveal, phone join, question and result, podium, results.
- [ ] **Step 2:** Run it, and prove that it can fail: break one expected score → FAIL, undo.
- [ ] **Step 3:** Fix what axe finds, in the app.
- [ ] **Step 4: Repeat.** 10 runs in a row, then 3 rounds of 6 runs in parallel, limited to 2 cores, each run with its own Redis, database and ports → all PASS.
- [ ] **Step 5:** CI job `e2e` (ubuntu-24.04, Redis and Mongo services, `playwright install --with-deps chromium`, report uploaded on failure). actionlint → clean.
- [ ] **Step 6:** Commit `test(e2e): a full game in four browsers, with accessibility checks`.

---

### Task 6: README and resume bullets

**Files:**
- Create: `README.md`, `docs/images/{editor,projector,player}.png`
- Modify: `PLAN.md` (§10), `.prettierignore` if needed

- §9 in its order: pitch, https://quizarena.minhajps.dev, place for the GIF; three real screenshots from the local app; Mermaid diagram from §1 with the real domains; engineering highlights; **Measured results** with metric, definition, local value, production value `⟨fill in⟩`, and the setup of each; the replica-restart result; coverage; tech stack; run locally; tests; deployment; decisions; limitations.
- "How to record the demo GIF": the §9 shot list with commands for Fedora (OBS, `ffmpeg`), under 10 MB.
- §10 bullets: coverage filled in from the real run; everything from production or real users stays `⟨fill in⟩`. No local number appears as if it came from AWS.

- [ ] **Step 1:** Write it. Follow "Run locally" word for word in a fresh clone in the scratch folder → the app starts.
- [ ] **Step 2:** Every number in the README appears in `docs/load-test/*.json` or in the coverage output; every relative link exists.
- [ ] **Step 3:** Commit `docs: readme with measured results`.

---

### Task 7: PLAN.md and DEPLOYMENT.md

**Files:**
- Modify: `PLAN.md`, `DEPLOYMENT.md`, `infra/.env.production.example`

- PLAN.md: status line; §0 and D10 say that the own domain is live since 2026-12-29; finished [CLAUDE] and [ME] items ticked; amendments 1–8 in D17 and §6; D1's file tree.
- DEPLOYMENT.md: own domain is the normal path, §5.0 stays as the option for someone without one. §8.1: type **Config**, not **Secret**. §11 rewritten to match the real commands, with `ORIGIN`, `--ssh quizarena`, real run time, and which numbers go where.
- **`docker compose` on the server:** 5 blocks lack `cd /opt/quizarena`: §5.4 (second), §9.1 (debug logs), §10.2, §11.4, and the one-liner in §11.3. The §12 fixes are single lines, so one sentence at the top of §12 and one in "How to read the code blocks" cover them. §5.0 and §9.1 "If env vars changed" get it in place.

- [ ] **Step 1:** Edit.
- [ ] **Step 2:** A script lists every fenced server block that uses `docker compose`, `./deploy.sh` or `.env` without the `cd` → none. Every command in §11 exists in `loadtest/package.json`.
- [ ] **Step 3:** Commit `docs: own domain is live, load test day matches the scripts`.

---

### Finish

- [ ] Fresh and in parallel where independent: `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test`, `pnpm build`, e2e, `docker build`, gitleaks.
- [ ] One whole-branch review by a fresh reviewer on the most capable model. Fix the findings test-first, run the affected checks again.
- [ ] If a fix touches the live path (sockets, game, Redis), measure Task 4 again: published numbers must belong to the code that is merged.
- [ ] Report: what was built, results, deviations, and your steps in order.
