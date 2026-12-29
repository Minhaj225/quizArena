# QuizArena — Project Plan

> Status: **APPROVED 2026-12-19.** All decisions D1–D22 approved in chat on 2026-12-19 (D10 with the interim-hostname amendment). Phases 1–4 are live on the own domain; Phase 5 is built (2026-12-29). Open: the [ME] items of Phase 5.
>
> Written 2026-12-19. Prices and versions were checked on that date (sources inline).

---

## 0. Scope and constraints (agreed in chat, 2026-12-19)

| Item | Value |
|---|---|
| Build window | 2026-12-19 → **2026-12-29** (10 days, ~6 h/day ≈ 60 h of your time) |
| Audience | 10–20 real users (friends/classmates). 500 players only as a **synthetic load test** |
| AWS account | Created **2026-12-19**, Free plan, **new sign-up experience** (AWS Builder ID, one project, region fixed to **Mumbai `ap-south-1`**). Free plan ends **~2027-06-19** (6 months) or earlier if credits run out |
| Domain | **Live since 2026-12-29:** site `https://quizarena.minhajps.dev`, API `https://quizarena-api.minhajps.dev`. Before that: sslip.io + `*.vercel.app` (D10 interim). Placeholder in both documents: `example.com` → `app.example.com`, `api.example.com` |
| GitHub | Public repo, created later. Placeholder `<gh-user>/quizarena` |
| Budget | ≤ $25/month; expected **≈ $5–6/month** (see DEPLOYMENT.md §0) |
| ML / LLM features | None |

### Scope B (APPROVED in chat, 2026-12-19)

**In:** host auth (JWT access + rotating refresh, httpOnly cookies) · quiz editor (single/multi/true-false, time limit, points, reorder with up/down buttons, draft/publish, duplicate) · lobby (room code + QR, live player list, kick, lock) · server-authoritative live game (synchronised question push, server-time answer window, speed + streak scoring, reveal + distribution, top-10 + own rank) · separate projector and host-control views · reconnect with rejoin token · podium, results saved, per-question analytics, CSV export · emailed host report via BullMQ · rate limiting, nickname filter, shared zod · 2 server replicas behind Caddy with the Socket.io Redis adapter · Docker, ECR, EC2, Vercel · GitHub Actions CI · Playwright e2e (1 host + 2 players) · Artillery load test (500 simulated players) · replica-restart test.

**Cut / deferred to stretch:** question images (S3) · drag-to-reorder with dnd-kit (up/down buttons first; dnd-kit only if a day is spare) · admin live-games page (replaced by `/metrics` JSON) · scheduled Redis backups (AOF persistence only) · heavy Framer Motion (only reveal + podium) · all original stretch items (practice mode, PWA, certificates, team mode, CSV import).

**Coverage target:** 70% lines on `apps/server` overall, **≥ 95% on the game engine** (scoring, state transitions, answer acceptance, de-duplication).

---

## 1. Architecture overview

```mermaid
flowchart LR
  subgraph Users
    P[Players' phones]
    H[Host laptop<br/>control view]
    PJ[Projector view]
  end

  subgraph Vercel["Vercel Hobby"]
    WEB["app.example.com<br/>React SPA (static)"]
  end

  subgraph EC2["EC2 t4g.small · ap-south-1 · Ubuntu 24.04 arm64 · Docker Compose"]
    CADDY["Caddy :443<br/>TLS (Let's Encrypt) + load balancer"]
    S1["server-1<br/>Express + Socket.io + BullMQ worker"]
    S2["server-2<br/>Express + Socket.io + BullMQ worker"]
    R[("Redis 8<br/>game state · leaderboards<br/>pub/sub adapter · BullMQ")]
  end

  ATLAS[("MongoDB Atlas<br/>free cluster (Mumbai)")]
  RESEND["Resend<br/>(email API)"]
  GH["GitHub Actions<br/>lint · test · build arm64"]
  ECR[("Amazon ECR<br/>quizarena-server")]

  P & H & PJ -->|HTTPS| WEB
  P & H & PJ -->|"HTTPS / WSS<br/>api.example.com"| CADDY
  CADDY --> S1 & S2
  S1 & S2 <--> R
  S1 & S2 -->|"batched writes<br/>at game end"| ATLAS
  S1 & S2 -->|"report job"| RESEND
  GH -->|"push via OIDC role"| ECR
  EC2 -.->|"pull via instance role"| ECR
  GH -.->|"git push triggers build"| Vercel
```

### Data flow: join → question → answer → leaderboard → game end

```mermaid
sequenceDiagram
  autonumber
  participant Pl as Player (phone)
  participant C as Caddy
  participant Sa as server-1
  participant Sb as server-2
  participant R as Redis
  participant Q as BullMQ (in Redis)
  participant M as Atlas

  Note over Pl,Sb: Host is connected to server-1, this player lands on server-2
  Pl->>C: WSS connect /play (websocket transport only)
  C->>Sb: proxied (any replica)
  Pl->>Sb: player:join {code, nickname, clientMsgId}
  Sb->>R: Lua: check room open/unlocked, nickname unique, add player
  Sb-->>Pl: ack {playerId, rejoinToken, snapshot}
  Sb->>R: publish lobby:update (Redis adapter)
  R-->>Sa: lobby:update fans out to host on server-1

  Note over Sa: Host clicks Start
  Sa->>R: Lua: LOBBY → QUESTION(0), startsAt = now+3s, endsAt = startsAt+limit
  Sa->>Q: add delayed job close-question (jobId gameId:0)
  Sa->>R: broadcast question:show to room game:{id}
  R-->>Sb: fan out → all players get the same payload at the same moment

  Pl->>Sb: answer:submit {qIndex, optionIds, clientMsgId}
  Sb->>R: Lua: phase==QUESTION(0)? redis TIME ≤ endsAt? HSETNX answer? score + ZINCRBY
  Sb-->>Pl: ack {accepted:true}  (duplicate → accepted:true, duplicate:true, no re-score)

  Q->>Sa: close-question fires (or promoted early when all answered)
  Sa->>R: Lua: QUESTION(0) → REVEAL(0) (idempotent), read distribution + ZREVRANGE top 10
  Sa->>R: broadcast question:reveal + leaderboard:update; player:result to each player room

  Note over Sa: … host clicks Next until the last question, then game ends
  Sa->>Q: add job persist-game (jobId gameId)
  Q->>Sb: worker (any replica) runs persist-game
  Sb->>M: 1 × GameSession insert, 1 × PlayerResult insertMany (batched)
  Sb->>Q: add job email-report (jobId gameId)
  Q->>Sa: worker sends email via Resend
```

---

## 2. Design decisions

Each record: context → options → trade-offs → recommendation → status.

### D1. Monorepo layout and type sharing — APPROVED 2026-12-19

**Options:** (a) pnpm workspaces, `packages/shared` compiled to `dist` with `tsc -b` project references; (b) pnpm workspaces, `packages/shared` consumed **as TypeScript source** (package `exports` points at `src/index.ts`; Vite and `tsx`/`tsup` compile it); (c) Turborepo/Nx on top.

**Trade-offs:** (a) is the "pure" way but adds a build step and watch-mode pain. (b) is simplest for a 10-day build: one source of truth, instant type changes in both apps; the server's production build bundles it with `tsup`. (c) adds caching we don't need at this size.

**Recommendation:** (b), no Turborepo.

```
quizarena/
├─ apps/
│  ├─ web/          React + Vite SPA
│  └─ server/       Express + Socket.io + BullMQ (one process)
├─ packages/
│  └─ shared/       zod schemas, socket event contracts, constants, scoring formula
├─ infra/
│  ├─ docker-compose.prod.yml
│  ├─ Caddyfile
│  ├─ redis.conf
│  └─ scripts/      deploy.sh, rollback.sh
├─ loadtest/        Artillery scenario + processor, scripted host, verifier, local production stack
├─ e2e/             Playwright test of a full game, with axe
├─ docs/            plans, raw load-test results, screenshots
├─ docker-compose.yml   local dev: Redis + MongoDB only (app runs on host)
├─ .github/workflows/   ci.yml, release.yml
├─ PLAN.md · DEPLOYMENT.md · README.md
```

`packages/shared` exports: zod schemas (`QuizSchema`, `QuestionSchema`, `JoinPayload`, `AnswerPayload` …), inferred types, a typed socket contract (`ClientToServerEvents`, `ServerToClientEvents` interfaces used by both `Server<…>` and `Socket<…>`), error codes, `PROTOCOL_VERSION`, and the pure `computeScore()` function (so the projector can show "how scoring works" with the exact same code, and unit tests cover one implementation; the Lua script mirrors it and a test asserts they agree).

### D2. Runtime and library versions — APPROVED 2026-12-19

Checked against the npm registry and nodejs.org on 2026-12-19.

| Thing | Version | Note |
|---|---|---|
| Node.js | **24 LTS** (`node:24-slim` images; `sudo dnf install nodejs24` on Fedora 44) | Node 26 is the newest LTS, but Fedora 44 ships `nodejs24` as a one-line install, Node 24 is supported until Apr 2028 (past the 6-month window), and it still bundles Corepack (Node 25+ dropped it). Boring wins. |
| pnpm | 10.x, pinned via `packageManager` field + Corepack | Vercel honours `packageManager` when `ENABLE_EXPERIMENTAL_COREPACK=1` is set. |
| TypeScript | **6.0.x** | **Flag:** TypeScript 7.x (the native Go compiler) is out, but `typescript-eslint` currently supports `>=4.8.4 <6.1.0`. Pin 6.0 until it catches up. |
| React | 19.x | |
| Vite | 8.x | |
| Redux Toolkit / RTK Query | 2.x | |
| React Router | 8.x (library/"declarative" mode, not framework mode) | An SPA on Vercel doesn't need framework mode. |
| Tailwind CSS | 4.x | |
| Motion (formerly Framer Motion) | `motion` 15.x | Same library, new package name. |
| socket.io / socket.io-client | 4.8.x | |
| @socket.io/redis-adapter | 8.x | See D11. |
| Express | 5.x | Async errors propagate natively. |
| Mongoose | 9.x | |
| ioredis | 6.x | BullMQ uses ioredis. |
| BullMQ | 6.x | |
| zod | 4.x | |
| pino / pino-http | 10.x | |
| Vitest | 5.x · Supertest 7.x · Playwright 1.66 · Artillery 2.0 + `artillery-engine-socketio-v3` | |
| ESLint 10 (flat config) · Prettier 3 · Husky 9 + lint-staged | | |
| Redis | `redis:8.6-alpine` | BullMQ needs ≥ 6.2. |
| Caddy | `caddy:2.11-alpine` | |
| Password hashing | `argon2` (argon2id) | Prebuilt binaries for linux-arm64; fallback `bcryptjs` if the arm64 build fails. |
| JWT | `jose` | Maintained, typed, no native deps. |
| Rate limiting | `rate-limiter-flexible` with Redis store | Shared across both replicas (an in-memory limiter would let a client double its budget by hitting the other replica). |
| Nickname filter | `obscenity` | Handles leetspeak variants. An allow list lets real names such as Harshit and Dikshit through (approved 2026-12-23). |
| QR code | `qrcode.react` | |

### D3. Game clock and state machine — APPROVED 2026-12-19

**State machine (per game, stored in Redis hash `g:{id}:state`):**

```
LOBBY ──start──▶ QUESTION(i) ──timer / all answered / host skip──▶ REVEAL(i)
                    ▲                                               │
                    └──────────── host "next" (i+1 < n) ────────────┤
                                                                    └── host "next" on last ─▶ ENDED
any state ──host "end"──▶ ENDED
```

Every transition is a **Lua script with a compare-and-set** on `(phase, qIndex)`: "move QUESTION(3) → REVEAL(3)" does nothing if the game is already in REVEAL(3). That makes every transition idempotent, so duplicates (two replicas, retried job, double-clicked button) are harmless.

**Where the timer runs — options:**

| | (a) `setTimeout` on the replica that started the question | (b) Owner lease: one replica "owns" a game via a Redis lock with heartbeat; others take over when the lease expires | (c) **BullMQ delayed job** `close-question` per question; deadline stored in Redis |
|---|---|---|---|
| Survives the replica restarting | ❌ timer lost, game stuck | ✅ after lease expiry (~5 s) | ✅ any replica's worker picks the job up |
| Works with 2 replicas | only if host stays on that replica | ✅ | ✅ |
| Complexity | lowest | highest (leases, fencing, heartbeats) | low — BullMQ already in the stack |
| Precision | ms | ms | ~ms to tens of ms (job promotion) — fine, because **correctness doesn't depend on it** (see below) |

**Recommendation: (c).** Correctness never depends on the job firing on time, because the answer script compares against the stored `endsAt` using **Redis `TIME`** as the single clock. A late job only delays the reveal; it can never let a late answer in. Early close (everyone answered, or host skips) promotes the delayed job (`job.promote()`), so there's one code path for closing.

**Synchronised push:** `question:show` carries `startsAt` (now + 3 s "get ready" countdown) and `endsAt` in server time. On connect, clients run a 5-sample clock sync (`time:sync` ack, NTP-style, keep the lowest-RTT sample) and render countdowns from `endsAt - (Date.now() + offset)`. Because every client schedules the reveal of the options at the same server instant, broadcast skew from network jitter is hidden behind the 3 s countdown. We measure both the raw receive skew and the effective "options visible" skew in the load test.

**Host disconnects mid-game:** the game keeps its state; the current question still closes on its timer and the game waits in REVEAL until the host reattaches (any replica, cookie auth) and clicks Next. Players see "Waiting for the host…". A game nobody resumes simply expires with its Redis TTL (6 h) and is not saved — only games that reach ENDED are persisted.

**Limits:** max **600 players** per game (`ROOM_FULL` beyond; leaves headroom over the 500-player test), max **50 questions** per quiz, time limit 5–120 s, nickname 2–20 chars. One host can create 30 games per hour, because every game keeps a copy of its quiz in Redis. Room codes are 6 random digits, regenerated on collision (`SET room:{code} NX`).

**Replica restart mid-game:** all state is in Redis, timers are BullMQ jobs, Socket.io clients auto-reconnect (Caddy routes them to the healthy replica), and players send `player:rejoin` with their token. The host's control view reconnects with its cookie and calls `host:attach` to get a fresh snapshot. Nothing is in a single replica's memory except open socket handles.

### D4. Socket event protocol and room design — APPROVED 2026-12-19

- **Namespaces:** `/host` (requires host access-token cookie in the handshake; used by both host control and projector views) and `/play` (no auth; join token flow). Separate namespaces keep auth middleware simple and stop players from ever calling host events.
- **Rooms:** `game:{id}` (everyone), `game:{id}:hosts`, `game:{id}:players`, `player:{playerId}` (one player's sockets, so a personal result reaches them on whichever replica they're on).
- **Acknowledgements:** every client→server event uses an ack callback with a typed result `{ ok: true, data } | { ok: false, code: ErrorCode, message }`. Clients use `socket.timeout(5000).emitWithAck()`; on timeout they retry with the **same `clientMsgId`** (safe because the server is idempotent, see D6).
- **Versioning:** handshake `auth: { v: PROTOCOL_VERSION }`. A mismatch is rejected in middleware with `PROTOCOL_MISMATCH`; the client shows "A new version is available — refresh". Payload changes that aren't backward compatible bump the version.
- **Validation:** every inbound payload is parsed with the zod schema from `packages/shared`; invalid → `ok:false, code:'BAD_REQUEST'`.
- **The correct answer never leaves the server before reveal.** `question:show` sends options only.

Full event table: §3.3.

### D5. Scoring formula and tie-breaking — APPROVED 2026-12-19

```
if wrong or no answer:  points = 0, streak = 0
if correct:
  speedFactor = 1 - (responseMs / timeLimitMs) / 2        # 1.0 instantly … 0.5 at the buzzer
  base        = round(questionPoints * speedFactor)
  streak      = streak + 1
  bonus       = round(base * min(streak - 1, 5) * 0.1)    # +10% per consecutive correct, capped at +50%
  points      = base + bonus
responseMs = answerReceivedAt(Redis TIME) - startsAt
```

- **Multi-choice:** all-or-nothing on exact set match. Partial credit is easy to argue about in an interview but hard to make feel fair; all-or-nothing is predictable.
- **Tie-break** (same total score): lower **cumulative response time on correct answers** ranks higher; then earlier join time. Encoded into the leaderboard sorted-set score so Redis does the ordering in one `ZREVRANGE`:
  `zscore = totalPoints * 1e9 + (999_999_999 - min(cumulativeCorrectMs, 999_999_999))`
  Max points ~10⁶ → max zscore ~10¹⁵, inside the 2⁵³ exact-integer range of a double. A unit test asserts this.
- Formula lives in `packages/shared/scoring.ts`, mirrored in the Lua answer script; a property test runs both on random inputs and asserts identical output.

### D6. Redis key design, persistence and memory — APPROVED 2026-12-19

Hash tags `{id}` keep a game's keys together (harmless on a single node, correct if ever moved to Redis Cluster, and required because Lua scripts must touch only declared keys).

| Key | Type | Contents | TTL |
|---|---|---|---|
| `room:{code}` | string | `gameId` (6-digit code → game) | 6 h; 1 h after the end, so that a reloaded phone still finds the podium (approved 2026-12-23) |
| `g:{id}:state` | hash | phase, qIndex, startsAt, endsAt, locked, hostId, quizId, playerCount, answeredCount | 6 h |
| `g:{id}:quiz` | string (JSON) | quiz snapshot incl. correct answers (server-only) | 6 h |
| `g:{id}:players` | hash | playerId → `{nickname, joinedAt, kicked, streak, cumCorrectMs, tokenHash}` | 6 h |
| `g:{id}:nicks` | hash | lower-cased nickname → playerId (uniqueness, and recognising a repeated join; approved 2026-12-23) | 6 h |
| `g:{id}:lb` | sorted set | playerId → zscore (D5) | 6 h |
| `g:{id}:lb:shown` | zset | copy of `lb` as of the last reveal: what players and hosts are shown, because a live score would give away whether an answer was right | 6 h |
| `g:{id}:a:{i}` | hash | playerId → `{optionIds, receivedAt, correct, points}` — **`HSETNX` is the de-dup**: second submit for the same player/question is a no-op | 6 h |
| `g:{id}:dist:{i}` | hash | optionId → count | 6 h |
| `rl:*` | (rate-limiter-flexible) | per-IP / per-socket counters. **Join limit is per-IP but generous (60/min)** because a whole classroom shares one college NAT IP; answer limit is per-socket (5 events/s) | short, set by the library |
| `bull:*` | BullMQ | queues | managed by BullMQ (`removeOnComplete`) |
| `socket.io#*` | pub/sub channels | Redis adapter | n/a (pub/sub, no keys) |

TTL is refreshed on every transition; after `persist-game` succeeds, keys are set to expire in 1 h (so a late results view still works).

**Amendments approved 2026-12-23 (Phase 4):**
- A finished game that is **not saved yet** stays for 7 days instead of 6 h, to outlive a long Atlas outage. Memory stays bounded, because starting a game needs MongoDB too.
- `games:active` (set, no TTL): every game that is running or not saved yet. Read by the sweep (D8) and `/metrics` (§7).
- `g:{id}:state` also has `startedAt`, `endedAt` and `saved`; each answer in `g:{id}:a:{i}` also has `responseMs`, because the next question overwrites `startsAt`.

**Answer acceptance script (`submitAnswer.lua`)** — one atomic round trip:
1. `TIME` → now.
2. Reject unless `phase == QUESTION` and `qIndex == i` and `now >= startsAt` and `now <= endsAt` (→ `WINDOW_CLOSED` / `NOT_STARTED`).
3. Reject if player missing or kicked.
4. `HSETNX g:{id}:a:{i} playerId …` → if 0, return `{accepted:true, duplicate:true}` and **do not** re-score.
5. Compute points (D5), update player streak/cumCorrectMs, `ZADD` new zscore, `HINCRBY` distribution and answeredCount.
6. Return `{accepted:true, answeredCount, playerCount}` so the caller can promote the close job when everyone answered.

Wrong answers also reset the streak at reveal time for players who didn't answer (done in the close script).

**Persistence / memory (`infra/redis.conf`):**
- `appendonly yes`, `appendfsync everysec` — at most ~1 s of game state lost if Redis itself crashes; BullMQ recommends AOF.
- `maxmemory 200mb`, **`maxmemory-policy noeviction`** — BullMQ requires `noeviction`; with any eviction policy Redis could silently delete queue keys. Memory headroom: one 500-player game ≈ a few MB.
- `requirepass` from env, Redis not published on the host (Compose internal network only).
- No scheduled RDB backups (cut). Results live in Atlas once a game ends; live state is disposable.

### D7. MongoDB schemas, indexes, embed vs reference — APPROVED 2026-12-19

Only REST, game-start and game-end touch Atlas; nothing in the live answer path does. That keeps us far below the free cluster's 100 ops/sec ([Atlas free cluster limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/): 512 MB storage, 100 ops/s, 500 connections).

```ts
User        { _id, email (unique, lowercased), passwordHash, name, createdAt }
RefreshToken{ _id, userId, familyId (indexed), tokenHash (unique), expiresAt (TTL index), revokedAt?, replacedBy? }
Quiz        { _id, ownerId, title, description?, status: 'draft'|'published',
              questions: [ { id, type: 'single'|'multi'|'tf', text, options:[{id,text}],
                             correctOptionIds:[id], timeLimitSec (5–120), points (0|500|1000|2000) } ],
              createdAt, updatedAt }
GameSession { _id, code, quizId, hostId, quizSnapshot (embedded copy at start),
              status: 'ended'|'aborted', startedAt, endedAt, playerCount,
              questionStats: [ { qIndex, eligible, answered, correct, avgResponseMs, distribution: {optionId: n} } ],
              hardestQIndex }
PlayerResult{ _id, gameId, playerId, nickname, finalScore, rank, correctCount, fromQ,
              answers: [ { qIndex, optionIds, correct, responseMs, points } ] }
```

- **`published` always means complete** (added 2026-12-23): a save that leaves a published quiz incomplete moves it back to `draft`, so `POST /api/games` can rely on the status. Two tabs editing the same quiz: the last save wins.
- **What the numbers mean** (approved 2026-12-23): `eligible` = players who could answer a question; `fromQ` = the first question a late joiner could answer. Accuracy = correct ÷ eligible, so no answer counts as wrong and late joiners are not blamed for earlier questions. Average response time covers all given answers. Hardest question = lowest accuracy; on a tie the slower one, then the earlier one. Kicked players appear nowhere.
- **`status`** (approved 2026-12-23): `ended` when every question was played, `aborted` when the host ended early. Questions never asked are not in `questionStats`. A game ended in the lobby is not saved.
- **Embed** questions in Quiz: always read and written together, capped at 50 questions → far under 16 MB.
- **Embed a `quizSnapshot`** in GameSession: later quiz edits must not rewrite history.
- **Separate `PlayerResult` collection** (reference by `gameId`): lets the CSV export stream with a cursor and keeps GameSession small; written with one `insertMany` (1 operation regardless of player count).
- Indexes: `User.email` unique · `Quiz {ownerId:1, updatedAt:-1}` · `GameSession {hostId:1, endedAt:-1}` · `PlayerResult {gameId:1, rank:1}` · `RefreshToken.tokenHash` unique · `RefreshToken.expiresAt` TTL.

### D8. End-of-game persistence and BullMQ jobs — APPROVED 2026-12-19

Every replica runs a worker for each queue (2 workers per queue total — this also proves the jobs are safe to run anywhere).

| Queue / job | Trigger | jobId (idempotency) | Attempts / backoff | Idempotency on the consumer side |
|---|---|---|---|---|
| `game-timers` / `close-question` | question starts (delayed by limit) | `{gameId}-{qIndex}-close`, removed on completion | 5, exponential 200 ms | Lua compare-and-set QUESTION(i)→REVEAL(i) |
| `game-persist` / `persist-game` | game ENDED | `{gameId}-persist` | 8, exponential 2 s (rides out Atlas blips) | `GameSession` upsert by `_id = gameId`; `PlayerResult` uses deterministic `_id = {gameId}:{playerId}` + `insertMany({ordered:false})` ignoring duplicate-key errors |
| `email` / `email-report` | after persist succeeds | `{gameId}-report` | 5, exponential 30 s | Resend `Idempotency-Key: report-{gameId}` header |

BullMQ ignores a second `add` with the same jobId while the job exists, so double triggers collapse at enqueue time too. `removeOnComplete: {age: 86400}`, `removeOnFail: {age: 7*86400}`. Failed jobs are visible in `/metrics` (queue counts).

**Amendments approved 2026-12-23 (Phase 4):**
- **A sweep backs up the persist job.** A replica can die between ending a game and adding its job, and 8 attempts cover only about 4 minutes of a MongoDB outage; after that BullMQ ignores a new job, because the failed one keeps its id. So every replica looks each 30 s for games in `games:active` that have ended but are not saved, and starts their job again.
- **"Email me the report" uses its own job id and idempotency key** (`{gameId}-report-{time}`, `report-{gameId}-{time}`), as BullMQ and Resend would ignore the automatic ones for 24 h. Limit: 5 per host per hour.
- **Without `RESEND_API_KEY`** the report job logs one line and succeeds, and the results page says so in place of the button.

### D9. Host auth and player rejoin tokens — APPROVED 2026-12-19

**Host:**
- Register/login → `argon2id` password check → issue **access JWT (15 min)** and **refresh token (7 days)**, both `httpOnly; Secure; SameSite=Lax` cookies. The access cookie has `Path=/`; the refresh cookie has `Path=/api/auth` so it's only sent to auth endpoints.
- Refresh token is an opaque random 32-byte value (not a JWT); only its SHA-256 hash is stored (`RefreshToken`). **Rotation with reuse detection:** each refresh revokes the old token and issues a new one in the same `familyId`. If a revoked token is presented again, the whole family is revoked (someone stole and used a token) → user must log in again.
- **Grace window** (amendment approved 2026-12-23): a token presented again within **10 s** of its rotation gets another token in the same family. Host control and projector are two tabs sharing one cookie; without this, both refreshing at once would look like theft and log the host out mid-game. Cost: a stolen token replayed within those 10 s goes undetected.
- RTK Query base query: on 401, call `/api/auth/refresh` once (mutex so parallel requests don't stampede), then retry.
- Socket `/host` handshake reads the access cookie (sent automatically because `app.` and `api.` are same-site and the client uses `withCredentials: true`). Expired access token mid-game: the client refreshes over REST and reconnects; the server keeps the socket until disconnect.
- CSRF: SameSite=Lax blocks cross-site POSTs; additionally the server rejects state-changing requests whose `Origin` isn't `CORS_ORIGIN`, and only accepts `application/json` bodies.

**Player rejoin:**
- On join the server returns `playerId` + `rejoinToken` (32 random bytes, base64url). Redis stores only its SHA-256 hash in the player record.
- Client stores `{gameId, playerId, rejoinToken}` in `localStorage` under the room code (survives tab close and network switch; not a cookie, so no cross-site issue).
- `player:rejoin {code, playerId, rejoinToken}` → constant-time hash compare → re-add socket to rooms → ack full snapshot (phase, current question with remaining time, whether this player already answered, score, rank). Kicked players get `KICKED`.
- Tokens die with the game keys (TTL).
- A kicked player's `playerId` is marked `kicked` (their score stays out of the leaderboard); nothing stops them joining again under a new nickname — acceptable for classrooms, and the host can kick again or lock the room.

**Who sees what:** results, analytics, CSV and the email report are host-only. Players see their own score/rank live and the podium at the end; there's no player-facing results page.

### D10. Cross-site cookie / CORS setup — APPROVED 2026-12-19

**Options:**
| | (a) `SameSite=None; Secure` cookies across `vercel.app` ↔ API host | (b) access token in memory + refresh cookie (still cross-site) | (c) **custom domain: `app.example.com` (Vercel) + `api.example.com` (EC2)** |
|---|---|---|---|
| Safari / Firefox | ❌ blocked as third-party cookies (Safari ITP blocks them by default) | ❌ the refresh cookie is still third-party → silent logout on reload | ✅ same registrable domain = same-site; first-party cookies |
| Complexity | low, but broken | medium | low |
| Cost | $0 | $0 | domain ≈ ₹100–900/yr |

Free subdomains don't help: `vercel.app` and `duckdns.org` are both on the Public Suffix List, so each subdomain counts as its own site.

**Interim, until the domain was bought (approved 2026-12-19, over since 2026-12-29; still the option for someone without a domain, DEPLOYMENT.md §5.0):** API at `<eip-with-dashes>.sslip.io` (free wildcard DNS that maps the name to the IP; Caddy gets a normal Let's Encrypt certificate for it), frontend at the Vercel production URL. Cookies use `SameSite=None; Secure` (env `COOKIE_SAMESITE=none`). Known limits during this period: host login fails in Safari/iOS (third-party cookies blocked), Resend can only email your own address. Players are unaffected (no cookies). Everything that differs is env/config (`COOKIE_SAMESITE`, `CORS_ORIGIN`, `API_DOMAIN`, `VITE_*`), so switching is a config change, not a code change. If sslip.io ever fails to issue a certificate (shared rate limits), fall back to a free DuckDNS subdomain.

**Final: (c)** — live since 2026-12-29 on `minhajps.dev`; login in Safari/iPhone checked. Cookies are host-only on `api.example.com` (no `Domain` attribute → not sent to other subdomains), `SameSite=Lax`. CORS on the server: `origin: https://app.example.com` (exact match, from env), `credentials: true`, methods `GET,POST,PATCH,DELETE`. Socket.io gets the same `cors` options. Vercel preview deployments (`*.vercel.app`) **cannot** log in — that's acceptable; previews are for UI review and the e2e test runs against local servers in CI.

### D11. Sticky sessions vs WebSocket-only transport — APPROVED 2026-12-19

Socket.io's default starts with HTTP long-polling and then upgrades. Long-polling sends several HTTP requests per session, and **all must hit the same replica** — so with 2 replicas you either need sticky sessions or no polling.

| | (a) Sticky sessions (Caddy `lb_policy cookie` or `ip_hash`) + polling fallback | (b) **WebSocket-only** (`transports: ['websocket']` on client and server) |
|---|---|---|
| Works behind restrictive proxies that block WS | ✅ falls back to polling | ❌ (rare today on 443 with TLS) |
| `ip_hash` problems | all players behind one college NAT land on the same replica → no real balancing | n/a |
| Cookie stickiness | needs the LB cookie sent cross-origin from the SPA | n/a |
| Replica restart | sticky cookie points at a dead replica until Caddy health-checks it out | reconnect simply goes to a healthy replica |
| Simplicity | more moving parts | one setting |

**Recommendation: (b) WebSocket-only, no stickiness**, Caddy `lb_policy least_conn` with active health checks on `/health`. WSS over 443 passes nearly every mobile carrier and campus network; documented as a known limitation. The Redis adapter handles cross-replica broadcasts. We use the classic `@socket.io/redis-adapter` (pub/sub; mature, v8) rather than the streams adapter (v0.3, younger); we don't need Socket.io's built-in connection-state recovery because our own rejoin token restores state from Redis.

### D12. Frontend state split — APPROVED 2026-12-19

| State | Where | Why |
|---|---|---|
| Server data over REST (user, quizzes, games, results) | **RTK Query** API slice with tags (`Quiz`, `Game`, `Me`) | caching, invalidation after edits, loading/error states for free |
| Quiz editor draft | local `useReducer` in the editor, saved via RTK Query mutation (debounced autosave + explicit Save) | edits are page-local; no need to put every keystroke in the global store |
| Live game (phase, question, countdown target, players, leaderboard, my result, connection status) | **`gameSlice` (Redux)** fed by a **socket middleware** | socket events become actions (`game/questionShown` …) — testable reducers, visible in Redux DevTools |
| The socket instance | module singleton outside the store (not serialisable) | middleware owns connect/disconnect; components dispatch intents (`game/submitAnswer`) |
| UI bits (toasts, theme) | small `uiSlice` | |
| Rejoin token | `localStorage` | survives reloads |

Player pages never touch RTK Query except `GET /api/rooms/:code` (room exists / locked check).

### D13. Quiz image storage — APPROVED 2026-12-19 (deferred)

**Decision: no images in the MVP** (Scope B). If added later as stretch: S3 bucket in ap-south-1 with presigned PUT uploads from the browser (`POST /api/uploads/presign` returns a 5-minute URL, max 1 MB, `image/webp|jpeg|png`), served via the S3 URL. Cost at this scale: S3 Standard ≈ $0.025/GB-month + requests — effectively cents. Free alternative: Cloudinary free plan. Schema keeps an optional `imageUrl` field on Question now so adding it later needs no migration.

### D14. Email provider for the host report — APPROVED 2026-12-19

**Options:** Resend (free: 3,000 emails/month, 100/day, 3 domains — [Resend pricing](https://resend.com/docs/knowledge-base/what-is-resend-pricing)); Amazon SES (needs sandbox exit approval, and the Free plan limits which services are usable); Brevo/Mailgun free tiers.

**Recommendation: Resend** with your domain verified (adds DKIM/SPF DNS records at your registrar). Simple HTTP API, idempotency keys, generous free tier for 10–20 users. The report: game summary, top 10, hardest question, per-question accuracy table, link to the results page, CSV attached.

### D15. Docker image design — APPROVED 2026-12-19

- One image: `quizarena-server` (the web app is built by Vercel, not Docker).
- **Multi-stage:** `deps` (pnpm fetch with lockfile, cached) → `build` (`tsup` bundles `apps/server` + `packages/shared` into `dist/`) → `runtime` from `node:24-slim` with `pnpm deploy --prod` output only.
- **arm64:** built **natively** on GitHub's free `ubuntu-24.04-arm` runners (free for public repos) — no QEMU emulation, so builds take minutes, not tens of minutes, and native modules (argon2) get the right binaries.
- **Non-root:** runs as the built-in `node` user (uid 1000); `NODE_ENV=production`; `tini`-style signal handling via `docker run --init` (`init: true` in Compose) so SIGTERM reaches Node for graceful shutdown.
- **Size target:** ≤ 290 MB uncompressed, ≈ 90 MB compressed (raised to 290 MB on 2026-12-23 for BullMQ; from 200 to 270 MB on 2026-12-19: `node:24-slim` alone is ≈ 245 MB unpacked). Alpine would be smaller but musl + native modules is a common source of pain; slim is the boring choice.
- `HEALTHCHECK` hitting `/health`. `.dockerignore` excludes `node_modules`, `.env*`, tests, `apps/web`.

### D16. CI/CD flow — APPROVED 2026-12-19

| Trigger | Workflow | Steps |
|---|---|---|
| Pull request | `ci.yml` | install (pnpm cache) → lint → typecheck → unit + integration tests (Redis + Mongo service containers) with coverage gate → build web + server. A second job next to it: Playwright e2e (server + web started locally in the job) |
| Push to `main` | `ci.yml` (same) then `release.yml` | build `linux/arm64` image on `ubuntu-24.04-arm` → push to ECR as `:<git-sha>` (**tags immutable**, no `latest`) using the GitHub OIDC role |
| Vercel | Vercel Git integration | preview per PR, production on `main` |
| Deploy backend | **manual, by you** | `ssh quizarena` → `./deploy.sh <git-sha>` → rolling restart (server-1, wait healthy, server-2) |
| Roll back | manual | `./rollback.sh` → redeploys the previous SHA recorded in `deploy-history.log` |

No automatic deploy to EC2 on purpose: you want to do and explain every production step; it also means no SSH key or AWS deploy permission lives in GitHub.

### D17. Testing and load-testing strategy — APPROVED 2026-12-19

| Layer | Tool | What |
|---|---|---|
| Unit | Vitest | scoring (incl. TS↔Lua parity property test), zod schemas, state-transition guards, nickname filter, token helpers |
| Redis/Lua | Vitest + real Redis (service container) | answer window edges (at `endsAt` exactly, 1 ms after), duplicate submit, kicked player, idempotent transitions |
| REST | Supertest + real Mongo + Redis | auth (register, login, refresh rotation, reuse detection), quiz CRUD + ownership, CSV |
| Socket integration | `socket.io-client` against **two in-process server instances sharing one Redis** | host on instance A, players on instance B: full game, late answer rejected, duplicate answer scored once, rejoin restores score, kill instance A mid-question → game completes |
| E2E | Playwright, 4 browser contexts (host, projector, 2 players) | create quiz → start → both players answer → reveal → podium → results page. Runs in CI on every PR |
| Load | Artillery 2 with a TypeScript processor | see below |

**Load test (honest measurement):**
- Scenario: 1 scripted host + **500 virtual players** join one game, 10 questions, each player answers after a random 1–8 s delay.
- Metrics (definitions written into the README so nobody can misread them):
  1. **Answer ack latency p95** — client time from `answer:submit` emit to ack.
  2. **Reveal fan-out latency p95** — from the server's `revealAt` timestamp (in the payload) to client receipt of `leaderboard:update`, using clock-sync-corrected time.
  3. **Question broadcast skew** — max − min client receive time of the same `question:show` across all 500 clients (one load-generator machine = one clock, so this is measurable without clock sync).
  4. Errors / rejected joins / disconnects, server CPU and memory (`docker stats`).
- Where it runs: (1) locally against `docker-compose.prod.yml` on your laptop (no cost, fast iteration); (2) from your laptop against production once, on a quiet day, ≤ 10 minutes. Both results are reported with instance size (t4g.small, 2 vCPU/2 GB, 2 replicas) and the client location (laptop in India on home broadband → Mumbai). Network data per run ≈ tens of MB — inside the free 100 GB/month internet egress.
- If 500 doesn't hold on t4g.small, we report the highest level that does, and what saturated. No invented numbers.
- **Replica-restart test:** during a 100-player run, `docker compose restart server-1`; pass = game finishes, no player loses score, zero accepted-after-close answers (checked by a post-game verifier script that compares every stored `receivedAt` with `endsAt`).

**Amendments approved 2026-12-29:**
- No `artillery-engine-socketio-v3`: it is deprecated and brings Artillery 1.7 along. Artillery 2 starts one processor function per player, which uses `socket.io-client` like the web app.
- Artillery is not a dependency (400 MB on every install): `run.ts` starts a pinned version with `pnpm dlx`.
- Percentiles come from the raw samples (nearest rank). Artillery's own ones are approximate; its JSON is kept as an attachment.
- The verifier reads Redis through a server container, read-only and without token hashes, until one hour after the game.
- One extra "latecomer" answers every question just after its end and must be refused. It is not one of the 500.
- The bypass token travels in the socket handshake, not in a header (Caddy logs headers), and lifts only the limit on joins.
- The load test needs the address of the site too (`ORIGIN`), because the API accepts writes only from there.

### D18. Server OS — APPROVED 2026-12-19

| | Ubuntu Server 24.04 LTS (arm64) | Amazon Linux 2023 (arm64) |
|---|---|---|
| Automatic security updates | `unattended-upgrades` on by default | repos are version-locked per release; auto-updates need manual `--releasever` handling |
| Docker | Docker's official apt repo (same vendor as your Fedora setup), Compose plugin included | Amazon's `docker` package; Compose plugin must be installed by hand |
| ECR login | `amazon-ecr-credential-helper` apt package | same, dnf package |
| Familiarity | apt | dnf (like Fedora) |
| AMI cost | free | free |

**Recommendation: Ubuntu 24.04 LTS** — fewer hand-made steps, automatic security patches, Docker straight from Docker. (24.04 over 26.04: more tutorials and answers online for when something breaks.)

### D19. Daily-use AWS identity and region — REVISED 2026-12-19

The account was created with AWS's **new sign-up experience**, which changes two things the first version assumed ([compare sign-up options](https://docs.aws.amazon.com/accounts/latest/reference/sign-up-for-aws.html)):

- **Identity:** there is no root user, and IAM users are programmatic only. Sign in with the AWS Builder ID, protected by MFA. No IAM users, no access keys.
- **Region:** assigned at sign-up and fixed. This account got **Mumbai `ap-south-1`** (seen in AWS Settings, although AWS's [region table](https://docs.aws.amazon.com/accounts/latest/reference/project-regions.html) lists India under Sydney).

**Decision:** stay on the Free plan. **Rejected:** upgrading and activating advanced features, which is irreversible, leaves the Free plan and isn't needed for Mumbai.

GitHub OIDC: the console's identity-provider page is unavailable on this account type, so the provider is created from CloudShell. Not yet verified on this account.

### D20. ECR authentication on EC2 — APPROVED 2026-12-19

**Options:** (a) `aws ecr get-login-password | docker login` on the server (needs AWS CLI; token expires after 12 h so every deploy re-logs in); (b) **`amazon-ecr-credential-helper`** configured in `~/.docker/config.json` (`"credHelpers": {"<acct>.dkr.ecr.ap-south-1.amazonaws.com": "ecr-login"}`) — Docker fetches fresh credentials from the instance role on every pull.

**Recommendation: (b).** No AWS CLI anywhere, no expiring login, no stored keys. Instance role uses the AWS managed policy `AmazonEC2ContainerRegistryPullOnly`.

### D21. Registrar and DNS — APPROVED 2026-12-19

Buy the domain at **Porkbun or Cloudflare Registrar** (at-cost pricing, free DNS, free WHOIS privacy) and keep DNS there. **Not Route 53:** a hosted zone costs $0.50/month and domain registration isn't something credits reliably cover. Records: `A api → <Elastic IP>`, `CNAME app → (value Vercel shows)`, plus Resend's DKIM/SPF records. Cloudflare users: keep the `api` record **DNS-only (grey cloud)** so Caddy can get its certificate and WebSockets go straight to EC2.

### D22. Memory plan for 2 GB — APPROVED 2026-12-19

| Container | `mem_limit` | Notes |
|---|---|---|
| server-1, server-2 | 450 MB each | `NODE_OPTIONS=--max-old-space-size=320` |
| redis | 256 MB | `maxmemory 200mb` |
| caddy | 96 MB | |
| OS + Docker | ~500 MB | |
| **Swap file** | 2 GB, `vm.swappiness=10` | safety net, not working memory |

Docker log rotation in `/etc/docker/daemon.json`: `json-file`, `max-size 10m`, `max-file 3`.

---

## 3. Data models, REST endpoints, socket events

### 3.1 Data models
See D7 (MongoDB) and D6 (Redis).

### 3.2 REST endpoints (all JSON; base `https://api.example.com`)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/auth/register` | – | create host account → sets cookies (rate-limited 20/h per IP) |
| POST | `/api/auth/login` | – | login → sets cookies (rate-limited 5/min per IP+email, 60/min per IP) |
| POST | `/api/auth/refresh` | refresh cookie | rotate refresh, new access cookie |
| POST | `/api/auth/logout` | refresh cookie | revoke family, clear cookies |
| GET | `/api/auth/me` | access | current user |
| GET | `/api/quizzes` | access | list own quizzes |
| POST | `/api/quizzes` | access | create draft |
| GET | `/api/quizzes/:id` | access (owner) | read |
| PATCH | `/api/quizzes/:id` | access (owner) | update (full questions array, zod-validated) |
| DELETE | `/api/quizzes/:id` | access (owner) | delete |
| POST | `/api/quizzes/:id/duplicate` | access (owner) | copy as draft "(copy)" |
| POST | `/api/quizzes/:id/publish` | access (owner) | validate completeness, set `published`; else 422 with `problems` |
| POST | `/api/games` | access | `{quizId}` (published only) → create live game in Redis → `{gameId, code}` |
| GET | `/api/games` | access | host's past games, the latest 100 |
| GET | `/api/games/:id` | access (owner) | `{state: 'saved', results}` with analytics, or `{state: 'live' \| 'saving'}` while there are none (approved 2026-12-23) |
| GET | `/api/games/:id/results.csv` | access (owner) | streamed CSV |
| POST | `/api/games/:id/email-report` | access (owner) | re-send the report (enqueues job); 409 without `RESEND_API_KEY`; 5 per hour |
| GET | `/api/rooms/:code` | – | `{exists, locked, phase}` for the join screen (rate-limited) |
| GET | `/health` | – | liveness: process up |
| GET | `/ready` | – | readiness: Redis + Mongo ping |
| GET | `/metrics` | `Authorization: Bearer $METRICS_TOKEN` | JSON metrics (§7) |

### 3.3 Socket events (`PROTOCOL_VERSION = 1`)

**Client → server (all with ack `{ok,data}|{ok:false,code,message}`)**

| Namespace | Event | Payload | Ack data | Who |
|---|---|---|---|---|
| both | `time:sync` | `{t0}` | `{serverNow}` | all |
| /play | `player:join` | `{code, nickname, clientMsgId}` | `{gameId, playerId, rejoinToken, snapshot}` | player |
| /play | `player:rejoin` | `{code, playerId, rejoinToken}` | `{snapshot}` | player |
| /play | `answer:submit` | `{gameId, qIndex, optionIds[], clientMsgId}` | `{accepted, duplicate?}` | player |
| /host | `host:attach` | `{gameId, role:'control'|'projector'}` | `{snapshot}` | host |
| /host | `lobby:lock` | `{gameId, locked}` | `{}` | host |
| /host | `player:kick` | `{gameId, playerId}` | `{}` | host |
| /host | `game:start` | `{gameId}` | `{}` | host |
| /host | `question:close` | `{gameId, qIndex}` | `{}` | host (skip timer) |
| /host | `question:next` | `{gameId, qIndex}` | `{}` | host |
| /host | `game:end` | `{gameId}` | `{}` | host |

Error codes: `BAD_REQUEST, UNAUTHORIZED, FORBIDDEN, NOT_FOUND, ROOM_LOCKED, ROOM_FULL, NICKNAME_TAKEN, NICKNAME_REJECTED, WINDOW_CLOSED, NOT_STARTED, KICKED, RATE_LIMITED, PROTOCOL_MISMATCH, INTERNAL`. REST only: `EMAIL_TAKEN` (409), `CONFLICT` (409, simultaneous writes), `QUIZ_INCOMPLETE` (422).

**Server → client**

| Event | Room | Payload |
|---|---|---|
| `lobby:update` | `game:{id}` | `{count, locked, hostConnected}`; hosts also get `players:[{id,nickname,connected}]` (approved 2026-12-23) |
| `question:show` | `game:{id}` | `{qIndex, total, type, text, options:[{id,text}], points, startsAt, endsAt, serverNow}` |
| `question:progress` | `game:{id}:hosts` | `{qIndex, answered, total}` (throttled to 4/s) |
| `question:reveal` | `game:{id}` | `{qIndex, correctOptionIds, distribution, revealAt}` |
| `leaderboard:update` | `game:{id}` | `{qIndex, top:[{rank,nickname,score}], revealAt}` |
| `player:result` | `player:{pid}` | `{qIndex, correct, points, totalScore, rank, streak}` |
| `player:kicked` | `player:{pid}` | `{}` |
| `game:ended` | `game:{id}` | `{podium:[{rank,nickname,score}], gameId}` |
| `game:snapshot` | socket | full state after reconnect (same shape as ack snapshot) |

---

## 4. Frontend

### 4.1 Route map

| Route | View | Auth |
|---|---|---|
| `/` | Landing: "Host a quiz" (→ sign in); big "Enter game code" from Phase 3 | – |
| `/status` | Connection check (Phase 1): round trip and which replica answered | – |
| `/play/:code?` | **Player** flow (code → nickname → lobby → question → result → podium) | – |
| `/login`, `/register` | Auth forms | – |
| `/dashboard` | Quiz list + past games | host |
| `/quizzes/new`, `/quizzes/:id/edit` | **Editor** | host |
| `/host/:gameId` | **Host control** view | host |
| `/projector/:gameId` | **Projector** view (big screen, opened in a second tab/window) | host |
| `/games/:gameId` | Results + analytics + CSV + resend report | host |

### 4.2 Key components
`QuestionEditorCard` (type switcher, options, correct toggle, time/points selects, up/down/duplicate/delete), `QuizMetaForm`, `PublishBar` (validation errors listed), `RoomCodeBadge` + `QrJoin`, `PlayerChips` (kick on host view), `Countdown` (driven by server `endsAt` + clock offset, `aria-live="polite"` announcements at 10/5 s), `AnswerGrid` (4 large colour+shape buttons; shapes so it isn't colour-only), `DistributionBars`, `Leaderboard`, `Podium` (Motion), `ConnectionBanner`, `ResultsTable`, `QuestionStatsChart` (plain SVG bars; no chart library).

### 4.3 The three views
- **Editor** (desktop-first): left list of questions (up/down reorder), right edit panel; keyboard: `Alt+↑/↓` move question, `Ctrl+S` save. Autosave draft every 3 s of inactivity.
- **Host control** (laptop): lobby with code, lock toggle, player chips with kick; during game: current question, answered count, "Close now", "Next", "End game", mini leaderboard. Doesn't show the big-screen content to save space.
- **Projector** (big screen, read-only): huge room code + QR in lobby; question + options + countdown; reveal with distribution bars; top-10 leaderboard; podium. High contrast, ≥ 32 px text; only questions too long for the screen get smaller, down to 20 px (approved 2026-12-23).
- **Player** (phone, mobile-first): one-thumb layout, answer grid fills the screen, haptic `navigator.vibrate` on correct/incorrect where supported.

### 4.4 UX states (player unless noted)

| State | What the user sees |
|---|---|
| Loading | skeletons; buttons disabled with spinner |
| Room not found / ended | "No game with code 123456" + retry |
| Room locked | "The host has locked this room" |
| Nickname taken / rejected | inline field error |
| Late join (game already running) | **allowed**: joins with 0 points from the next question; current question shows "Wait for the next question" |
| Reconnecting | top banner "Reconnecting…" (amber), inputs disabled; auto-rejoin with token; on success banner turns green and fades |
| Rejoin failed | "We couldn't get you back in" + "Join again" |
| Answer submitted | "Answer locked in — waiting for others" |
| Too late | "Time's up" (client locks at `endsAt`; server is the judge) |
| Kicked | "You were removed by the host" — no auto-rejoin |
| Game over | podium + own rank and score |
| Host: player disconnects | chip greys out; still in leaderboard |
| Host: protocol mismatch | "New version available — refresh" |

Accessibility: semantic buttons, visible focus rings, all actions keyboard-reachable, `aria-live` for countdown and results, colour + shape on answers, contrast ≥ 4.5:1 checked with axe in the Playwright run (`@axe-core/playwright`, one check per view).

---

## 5. Build plan (10 days)

Legend: **[ME]** = you do it by hand (AWS, Vercel, DNS, accounts). **[CLAUDE]** = I write the code/files; you review. Each day ≈ 6 h of your time.

### Phase 1 — Walking skeleton, deployed (Days 1–3: Sat 19 – Mon 21 Dec)

- [x] [ME] DEPLOYMENT.md §1: MFA on your sign-in, confirm region Mumbai, budgets ($1 and $25, credits excluded), Free Tier alerts.
- [x] [ME] Install Node 24 + pnpm on Fedora; confirm Docker Engine works (`docker run hello-world`).
- [x] [CLAUDE] Monorepo scaffold (pnpm workspaces, TS 6 strict, ESLint flat config, Prettier, Husky + lint-staged), `docker-compose.yml` for local Redis + Mongo.
- [x] [CLAUDE] `packages/shared`: protocol version, `time:sync` contract, env schema.
- [x] [CLAUDE] `apps/server`: Express 5, pino, `/health`, `/ready`, Socket.io with Redis adapter, `time:sync` handler, graceful shutdown, `INSTANCE_ID` in every response header (`X-Instance`) so you can see the load balancer working.
- [x] [CLAUDE] `apps/web`: Vite + React + Tailwind + RTK store; a page that connects over WSS and shows round-trip time and which instance answered.
- [x] [CLAUDE] Dockerfile, `infra/` (compose prod, Caddyfile, redis.conf, deploy/rollback scripts), `ci.yml`, `release.yml`.
- [x] [ME] Create GitHub repo, push. DEPLOYMENT.md §2 (ECR + OIDC role) → first image in ECR.
- [x] [ME] DEPLOYMENT.md §3–§8: EC2, server setup, DNS + Caddy HTTPS, Atlas, first deploy, Vercel + custom domain.

**Acceptance:** `https://<eip-with-dashes>.sslip.io/health` returns 200 with a valid Let's Encrypt cert; the Vercel production URL shows a WSS round trip to production and alternates `server-1`/`server-2` across reloads; CI green on `main`; image in ECR tagged with the commit SHA.
**Demo:** open the site on your phone over mobile data → round trip works → `docker compose stop server-1` on EC2 → page reconnects to `server-2` → `docker compose start server-1`.

### Phase 2 — Auth and quiz editor (Days 4–5: Tue 22 – Wed 23 Dec)

- [x] [CLAUDE] User + RefreshToken models; register/login/refresh/logout/me; rotation + reuse detection; Supertest suite.
- [x] [CLAUDE] Quiz model + CRUD + duplicate + publish validation; ownership checks; tests.
- [x] [CLAUDE] Web: auth pages, RTK Query base query with refresh mutex, protected routes, dashboard, editor (all question types, up/down reorder, autosave, publish errors).
- [x] [ME] Resend: sign up, create an API key (sends to your own address until the domain is verified).
- [x] [ME] Deploy the new tag (DEPLOYMENT.md §9) — your first rolling update.

**Acceptance:** register → create a 5-question quiz with all three types → publish → reload → still logged in (refresh works) in Chrome and Firefox (Safari/iPhone after the domain switch); server tests ≥ 70% so far.
**Demo:** build a quiz from scratch on the live site.

### Phase 3 — Live game (Days 6–8: Thu 24 – Sat 26 Dec)

- [x] [CLAUDE] Game engine: Redis keys, Lua scripts (create, join, submit, transitions), BullMQ `close-question`, scoring in shared + Lua parity test.
- [x] [CLAUDE] Socket handlers for /host and /play, rooms, acks, zod validation, rate limits, nickname filter.
- [x] [CLAUDE] Two-instance socket integration tests (cross-replica game, late answer, duplicate answer, rejoin, kill instance mid-question).
- [x] [CLAUDE] Web: player flow, host control, projector, socket middleware + `gameSlice`, reconnect banner + auto-rejoin, kick/lock, late join.
- [x] [ME] Deploy; play a real game with 3–5 friends on their phones; note every rough edge.

**Amendment approved 2026-12-23:** ending a game during a question reveals that question first, so the final scores never contain points nobody saw.

**Acceptance:** a full 10-question game with players split across both replicas (visible in logs) works on production; killing a replica mid-question doesn't lose any score; a duplicate submit is scored once (test); an answer 1 ms after `endsAt` is rejected (test).
**Demo:** projector on a laptop/TV, 3+ phones, host on a second tab.

### Phase 4 — Game end, results, report (Day 9: Sun 27 Dec)

- [x] [CLAUDE] `persist-game` job, GameSession/PlayerResult, analytics (accuracy, avg response, hardest question), results page, CSV stream, `email-report` via Resend, podium animation.
- [x] [CLAUDE] `/metrics` endpoint.
- [x] [ME] Deploy; run a game; receive the email; download CSV.

**Amendment approved 2026-12-23:** the page fetches the CSV and then saves it, instead of linking to the API. With site and API on unrelated domains, Firefox keeps the login cookie separate per site, so a link would arrive logged out; it would also fail once the access token has expired.

**Acceptance:** after a game, results page + CSV + email all match; re-running the persist job doesn't duplicate data (test).

### Phase 5 — Prove it and ship (Day 10: Mon 28 Dec, buffer Tue 29 Dec)

- [x] [CLAUDE] Playwright e2e (host + projector + 2 players) in CI with axe checks.
- [x] [CLAUDE] Artillery scenario + processor (metrics 1–3), answer-window verifier script.
- [ ] [ME] Run the load test once against production (DEPLOYMENT.md §11), and the replica-restart test; record numbers. Local runs of both are done: `docs/load-test/`.
- [x] [ME] **Buy the domain and switch** (DEPLOYMENT.md §5.1, §8.2, §6b, env `COOKIE_SAMESITE=lax`) — at the latest on Day 9, before the real session. Then check login in Safari/iPhone.
- [ ] [ME] Real session with 10–20 people; collect 2–3 quotes/feedback.
- [x] [CLAUDE] README with measured results, architecture diagram, demo GIF instructions; fill resume bullets with **your** measured numbers.
- [ ] [ME] Record the 60-second demo GIF.

**Acceptance:** CI runs e2e green; README "Measured results" filled with real numbers and the test setup; site live.

**If behind schedule, cut in this order:** axe checks → host-report CSV attachment → production load run (keep the local one) → per-question chart (keep table) → late join.

---

## 6. Environment variables and secrets

| Variable | Where | Local (`apps/server/.env`) | Production (`/opt/quizarena/.env` on EC2) |
|---|---|---|---|
| `NODE_ENV` | server | `development` | `production` |
| `PORT` | server | `3000` (`3001` for 2nd local instance) | `3000` |
| `INSTANCE_ID` | server | `local-1` | `server-1` / `server-2` (set per service in compose) |
| `MONGODB_URI` | server | `mongodb://localhost:27017/quizarena` | Atlas `mongodb+srv://…/quizarena` |
| `REDIS_URL` | server | `redis://localhost:6379` | `redis://redis:6379` (password passed separately) |
| `REDIS_PASSWORD` | redis + server | (empty locally) | `openssl rand -hex 32` |
| `JWT_ACCESS_SECRET` | server | any 32+ chars | `openssl rand -base64 48` |
| `ACCESS_TOKEN_TTL` / `REFRESH_TOKEN_TTL` | server | `15m` / `7d` | same |
| `CORS_ORIGIN` | server | `http://localhost:5173` | `https://app.example.com` |
| `COOKIE_SECURE` | server | `false` | `true` |
| `COOKIE_SAMESITE` | server | `lax` | `lax`; `none` only without your own domain (sslip.io + vercel.app) |
| `APP_URL` | server (email links) | `http://localhost:5173` | `https://app.example.com` |
| `RESEND_API_KEY` | server | optional (emails not sent when empty) | from Resend |
| `EMAIL_FROM` | server | required once `RESEND_API_KEY` is set | `QuizArena <reports@example.com>` |
| `METRICS_TOKEN` | server | `dev` | `openssl rand -hex 24` |
| `LOG_LEVEL` | server | `debug` | `info` |
| `TRUST_PROXY` | server | `0` | `1` (Caddy in front → real client IP for rate limits) |
| `RATE_LIMIT_BYPASS_TOKEN` | server | empty | at least 16 characters, or **empty**: set only during a load test (500 sockets from one laptop IP would otherwise hit the per-IP join limit), removed right after |
| `GIT_SHA` | image (build arg, not secret) | `dev` | commit SHA, shown by `/health` so you can confirm what's deployed |
| `IMAGE_TAG` | compose | – | git SHA being deployed |
| `ECR_REGISTRY` | compose | – | `<account-id>.dkr.ecr.ap-south-1.amazonaws.com` |
| `API_DOMAIN` | Caddy | – | `api.example.com` |
| `ACME_EMAIL` | Caddy | – | your email (Let's Encrypt expiry notices) |
| `VITE_API_URL` | web (build time) | `http://localhost:3000` | `https://api.example.com` (Vercel env) |
| `VITE_SOCKET_URL` | web (build time) | `http://localhost:3000` | `https://api.example.com` (Vercel env) |
| `AWS_ROLE_ARN` | GitHub Actions **variable** | – | ARN of the OIDC push role (not a secret) |
| `AWS_REGION`, `ECR_REPOSITORY` | GitHub Actions variables | – | `ap-south-1`, `quizarena-server` |

**Secret handling rules**
- `.env*` in `.gitignore` from the first commit; only `.env.example` files (no values) are committed. A `gitleaks` step in CI fails the build if a secret pattern is committed.
- Nothing secret is baked into images: config comes from env at runtime; the Dockerfile has no `ARG`/`ENV` secrets.
- On EC2: `/opt/quizarena/.env` owned by `ubuntu`, `chmod 600`; written by you over SSH (`nano`), never `scp`'d from a file in the repo.
- GitHub: **no AWS keys at all** (OIDC). The only CI "secrets" are none; role ARN is a non-secret variable.
- Vercel env vars hold only public URLs (anything `VITE_*` ends up in the browser bundle — never put secrets there).
- Atlas: a dedicated DB user with `readWrite` on `quizarena` only; network access limited to the Elastic IP (+ your dev IP while developing).

---

## 7. Observability

- **Logs:** pino JSON to stdout → Docker json-file (rotated). Every log line carries `instance`, and request logs carry `reqId`; socket events log `gameId`, `event`, `playerId`, duration. Read with `docker compose logs -f server-1 | npx pino-pretty` (on the laptop: `ssh quizarena 'cd /opt/quizarena && docker compose logs -f --no-log-prefix server-1' | pnpm dlx pino-pretty`).
- **`/health`**: 200 if the process is up (Caddy + Docker health checks). **`/ready`**: pings Redis and Mongo (used after deploys).
- **`/metrics`** (bearer token, JSON): per instance — uptime, connected sockets per namespace, event-loop lag p99 (`perf_hooks.monitorEventLoopDelay`), heap and process memory used, running and unsaved games (from the Redis set `games:active`), BullMQ counts per queue (waiting/active/delayed/failed), answers accepted/duplicate/rejected since boot. `games` and `queues` are `null` while Redis does not answer.
- **Admin view:** cut (Scope B). `curl -H "Authorization: Bearer …" https://api.example.com/metrics | jq` replaces it.
- **CloudWatch (free basic metrics):** CPU utilization alarm (> 80% for 10 min) and `StatusCheckFailed` alarm with EC2 **recover** action, both emailing you via SNS. (Memory isn't in basic metrics without the CloudWatch agent — we use `docker stats` and `/metrics` instead.)

---

## 8. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| **Free plan ends ~2027-06-19** (must upgrade to keep running) | site goes down; resume link dies | Calendar reminder 2027-06-01. Decide then: upgrade to Paid plan or tear down (DEPLOYMENT.md §13), exporting data first. Keep the demo GIF + README results so the project survives the shutdown. |
| Credits run out early (Free plan ends) | same | Budgets with credits **excluded** at $1 and $25; weekly cost check; expected spend ≈ $35 total over 6 months vs ~$100–200 credits. |
| t4g.small free trial ends 2027-12-31 or changes | +$8/month | Already budgeted (worst case ≈ $14/month). |
| CPU credits: T4g in "unlimited" mode bills surplus credits even during the free trial | surprise charges | Launch with **credit specification = standard** (throttles instead of billing). |
| 2 GB RAM | OOM kills mid-game | per-container limits (D22), swap, load test proves headroom, `docker stats` during tests. |
| Atlas 100 ops/s | throttled writes | no Atlas calls in the live path; one `insertMany` per game; connection pool `maxPoolSize: 10` per replica. |
| Atlas free cluster pauses after long inactivity | first request fails | server holds a connection; `/ready` check in weekly routine. |
| **Single instance = single point of failure** during a live session | game lost | state in Redis with AOF, Docker `restart: unless-stopped`, EC2 auto-recovery alarm; before a real session: deploy the day before, not the hour before; check `/ready`. Honest README note: replicas prove horizontal scaling of the app tier, not HA of the box. |
| WebSockets blocked / flaky on mobile networks | player can't join / drops | WSS on 443; auto-reconnect with backoff + rejoin token; 25 s ping interval keeps NAT mappings alive. Known limitation: no polling fallback (D11). |
| Let's Encrypt certificate renewal | HTTPS breaks after 90 days | Caddy renews automatically ~30 days before expiry; `caddy_data` volume persists certs (avoids rate limits on restart); ACME email warns you; monthly `curl -vI` check in ops routine. |
| Let's Encrypt rate limits during setup | can't get cert for a week | First run uses Let's Encrypt **staging** (Caddy `acme_ca` line), switch to production once it works. |
| Vercel Hobby terms (non-commercial only) | n/a for a portfolio | fine as long as it stays non-commercial. |
| 10-day schedule slips | unfinished features | cut order at the end of §5; Phase 1 deploys on Day 3 so deployment risk is retired early. |
| You lose the `.pem` key | can't SSH | keep a backup in your password manager; EC2 Instance Connect is a console fallback (needs port 22 from AWS's IP range — documented in troubleshooting). |

---

## 9. README outline

1. **QuizArena** — one-line pitch + live link + 60-second demo GIF (top).
2. What it does (host / player / projector) — 3 screenshots.
3. **Architecture** — the Mermaid diagram from §1 + one paragraph on why each piece exists.
4. **Engineering highlights** — server-authoritative clock with Redis `TIME`; idempotent answers via `HSETNX` in Lua; BullMQ timers that survive replica restarts; 2 replicas behind Caddy with the Redis adapter; WebSocket-only transport decision.
5. **Measured results** — table: metric, definition, value, setup (instance size, replicas, client location, date). Includes the replica-restart result and coverage %. Raw Artillery report linked.
6. Tech stack (badges).
7. Run locally (Fedora/Linux): prerequisites, `docker compose up -d`, `pnpm dev`.
8. Tests: how to run unit / integration / e2e / load.
9. Deployment summary + link to DEPLOYMENT.md.
10. Decisions — link to PLAN.md §2.
11. Limitations and what I'd do next (HA, images, practice mode).

**Demo GIF plan (60 s):** 0–8 s create a 3-question quiz (sped up) → 8–15 s start game, projector shows code + QR → 15–25 s three phones join (split screen) → 25–40 s question, answers, reveal with distribution → 40–48 s kill `server-1` in a terminal overlay, players reconnect, game continues → 48–55 s podium → 55–60 s results + CSV + email. Record with OBS (`sudo dnf install obs-studio`), convert with `ffmpeg` → GIF/MP4 < 10 MB.

---

## 10. Draft resume bullets (fill `[ ]` only with measured numbers)

Open: **[N]** players of the real session (30 Dec). The load-test numbers are from the **production** run of 2026-12-29 (README, "Measured results"): p95 answer ack 120.484 ms, question-broadcast skew median 27 ms and maximum 140 ms.

- Built **QuizArena**, a real-time multiplayer quiz platform (**React, Redux Toolkit, Node.js/Express, TypeScript, Socket.io, Redis, BullMQ, MongoDB**) used by **[N]** players in live sessions; deployed on **AWS EC2 (Graviton) with Docker Compose, Caddy and ECR**, CI/CD via GitHub Actions with OIDC (no stored AWS keys).
- Scaled WebSocket traffic horizontally across **2 Node replicas** using the **Socket.io Redis adapter**; load-tested **500 concurrent players** in one game with **p95 answer-ack latency of 120.5 ms** and **27 ms** median question-broadcast skew on a 2-vCPU/2 GB instance.
- Made game logic **server-authoritative and idempotent**: atomic **Redis Lua** scripts enforce answer windows on a single clock and de-duplicate retries; **BullMQ** delayed jobs drive question timers so a game **survives a replica restart mid-question with zero lost scores** (verified by automated test and in a 100-player game).
- Implemented secure host auth with **short-lived JWT + rotating refresh tokens with reuse detection** in httpOnly cookies, shared **zod** contracts between client and server, and **98%** server line coverage (measured 2026-12-29: 98.22%) with a **Playwright** e2e test of a full game on four screens in CI.

---

## 11. Decision summary (for approval)

| # | Decision | Recommendation | Status |
|---|---|---|---|
| — | Scope | Scope B (above) | **APPROVED (chat, 2026-12-19)** |
| D1 | Monorepo & type sharing | pnpm workspaces, shared consumed as TS source, no Turborepo | **APPROVED** |
| D2 | Versions | Node 24 LTS, TS 6.0 (not 7), pnpm 10, React 19, Vite 8, Express 5, Mongoose 9, BullMQ 6, Redis 8.6, Caddy 2.11 | **APPROVED** |
| D3 | Game clock | Redis `TIME` as the clock, Lua CAS transitions, BullMQ delayed `close-question` jobs | **APPROVED** |
| D4 | Socket protocol | `/host` + `/play` namespaces, ack everything, zod, `PROTOCOL_VERSION` handshake | **APPROVED** |
| D5 | Scoring | speed 50–100% of points, +10%/streak capped +50%, all-or-nothing multi, tie-break by correct-answer time, then the earlier join: player ids start with a number counting down from 9999 | **APPROVED**, tie-break amended 2026-12-23 |
| D6 | Redis | keys as listed, `HSETNX` de-dup in Lua, AOF everysec, `noeviction`, 200 MB; `room:{code}` stays 1 h after the end | **APPROVED**, amended 2026-12-23 |
| D7 | MongoDB | embed questions + quiz snapshot; separate PlayerResult; listed indexes | **APPROVED** |
| D8 | BullMQ jobs | 3 queues, deterministic jobIds (with hyphens: BullMQ refuses colons), retries with backoff, idempotent consumers | **APPROVED** |
| D9 | Auth & rejoin | 15-min access + 7-day rotating refresh with reuse detection (cookies); hashed rejoin token in localStorage | **APPROVED** |
| D10 | Cookies/CORS | custom domain `app.`/`api.`, SameSite=Lax host-only cookies, exact-origin CORS | **APPROVED** |
| D11 | Transport | WebSocket-only, no sticky sessions, Caddy least_conn + health checks | **APPROVED** |
| D12 | Frontend state | RTK Query for REST, `gameSlice` via socket middleware, local reducer for editor | **APPROVED** |
| D13 | Images | deferred; S3 presigned plan documented | **APPROVED** |
| D14 | Email | Resend free plan with verified domain | **APPROVED** |
| D15 | Docker image | multi-stage, `node:24-slim`, native arm64 runner, non-root, ≤ 290 MB | **APPROVED**, limit amended 2026-12-23 |
| D16 | CI/CD | PR: lint/typecheck/test/build/e2e; main: push `:<sha>` to ECR; manual deploy + rollback scripts | **APPROVED** |
| D17 | Testing | unit + Redis/Lua + Supertest + 2-instance socket tests + Playwright + Artillery 500 + restart test | **APPROVED** |
| D18 | Server OS | Ubuntu 24.04 LTS arm64 | **APPROVED** |
| D19 | AWS identity and region | new sign-up experience: Builder ID + MFA; region Mumbai; stay on Free plan | **REVISED** |
| D20 | ECR auth on EC2 | `amazon-ecr-credential-helper` + instance role `AmazonEC2ContainerRegistryPullOnly` | **APPROVED** |
| D21 | DNS | Porkbun/Cloudflare registrar DNS, not Route 53 | **APPROVED** |
| D22 | Memory | per-container limits, 2 GB swap, log rotation | **APPROVED** |
