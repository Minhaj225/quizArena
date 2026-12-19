# Phase 1 — Walking Skeleton Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A deployable skeleton: pnpm monorepo, a Node server (Express + Socket.io + Redis adapter) with health/readiness and a `time:sync` round trip, a React status page that shows the round trip and which replica answered, a production Docker image, the `infra/` files for EC2, and CI that pushes arm64 images to ECR.

**Architecture:** `packages/shared` (TS source, no build) holds the protocol contract and the clock-offset math. `apps/server` is built by `createApp()` / `createSocketServer()` factories so tests can start two in-process instances sharing one Redis. `apps/web` keeps the socket in a middleware that dispatches into a `connectionSlice`. Production runs two server replicas behind Caddy via `infra/docker-compose.prod.yml`.

**Tech Stack:** Node 24, pnpm 10.34.x, TypeScript 6.0.x, Express 5, Socket.io 4.8 + `@socket.io/redis-adapter` 8, ioredis 6, Mongoose 9, pino 10 / pino-http 11, zod 4, React 19, Vite 8, Redux Toolkit 2, Tailwind 4, Vitest 5, Supertest 7, tsup 9, Docker, Caddy 2.11, Redis 8.6, GitHub Actions.

**Spec:** `PLAN.md` (decisions D1–D22, §5 Phase 1, §6 env vars) and `DEPLOYMENT.md` (§2–§8, §5.0 interim sslip.io hostname). Read both.

## Global Constraints

- Node **24** everywhere: `engines.node: ">=24 <25"`, `.nvmrc` = `24`, images `node:24-slim`. `@types/node` pinned to `^24`.
- `packageManager: "pnpm@10.34.10"` in the root `package.json`.
- TypeScript **6.0.x** (not 7 — `typescript-eslint` supports `<6.1.0`), `strict: true`, `noUncheckedIndexedAccess: true`, ESM (`"type": "module"`) in every package.
- `packages/shared` is consumed **as TS source**: its `package.json` `exports` points at `./src/index.ts`; no build step. Package name `@quizarena/shared`.
- Socket.io is **WebSocket-only** on both sides: `transports: ['websocket']`. No sticky sessions.
- Handshake carries `auth: { v: PROTOCOL_VERSION }`; `PROTOCOL_VERSION = 1`.
- Every client→server event uses an ack typed `Ack<T> = { ok: true; data: T } | { ok: false; code: ErrorCode; message: string }`.
- Every HTTP response carries `X-Instance: <INSTANCE_ID>`.
- Env var names exactly as PLAN.md §6. The server validates env with zod at startup and exits non-zero naming the bad variable.
- No secrets in the repo or the image. Only `.env.example` / `.env.production.example` files (no values) are committed.
- Docker image: multi-stage, runtime `node:24-slim`, runs as user `node`, `GIT_SHA` build arg → env, size ≤ 270 MB uncompressed, built natively for `linux/arm64` on `ubuntu-24.04-arm`.
- ECR tags are the full git SHA; tags are immutable; never `latest`.
- Memory limits (D22): server-1/server-2 `450m` each with `NODE_OPTIONS=--max-old-space-size=320`, redis `256m` (`maxmemory 200mb`, `noeviction`, `appendonly yes`, `appendfsync everysec`), caddy `96m`.
- Local dev: Redis and Mongo in `docker-compose.yml` with **named volumes** (no bind mounts → no SELinux `:Z` needed); the apps run on the host.

## Review Focus

1. **`CORS_ORIGIN` written slightly wrong** (trailing slash, or a comma-separated list for local + prod) → server normalises: split on commas, trim, strip trailing `/`; exact-match only. Pinned in Task 3.
2. **Redis unavailable** (at boot or mid-run) → the process must not crash on ioredis `error` events; `/health` stays 200, `/ready` returns 503 naming `redis: "down"`. Pinned in Task 3 and Task 5.
3. **SIGTERM while sockets are connected** (every rolling deploy) → shutdown finishes before Compose's 20 s `stop_grace_period` even if a close hangs (hard exit after 15 s), and connected clients get a disconnect so they reconnect to the other replica. Pinned in Task 5.
4. **Malformed or missing socket payloads** (`time:sync` with a string, no ack callback, wrong protocol version, no `auth`) → ack `{ok:false, code:'BAD_REQUEST'}` or `connect_error` `PROTOCOL_MISMATCH`; the server never throws. Pinned in Task 4.
5. **Phone loses network / server restarts** → the status page shows `reconnecting`, stops sending `time:sync` while disconnected (no piled-up timeouts), and returns to `connected` with a fresh instance name. Pinned in Task 6.

---

## File Structure

```
package.json                      root scripts, packageManager, devDeps (eslint, prettier, husky, lint-staged, typescript)
pnpm-workspace.yaml               apps/*, packages/*
tsconfig.base.json                shared compiler options
eslint.config.js                  flat config (typescript-eslint + react-hooks for web)
.prettierrc.json, .prettierignore
.husky/pre-commit                 pnpm lint-staged
.nvmrc, .gitignore (extend), .gitleaks.toml (default rules)
docker-compose.yml                local Redis 8.6 + Mongo 8
packages/shared/
  package.json, tsconfig.json, vitest.config.ts
  src/index.ts                    re-exports
  src/protocol.ts                 PROTOCOL_VERSION, ErrorCode, Ack, event contracts, TimeSync schemas
  src/clock.ts                    clock-sync math
  src/health.ts                   HealthResponse / ReadyResponse schemas
  test/*.test.ts
apps/server/
  package.json, tsconfig.json, tsup.config.ts, vitest.config.ts, .env.example
  src/config.ts                   loadConfig(env) → Config (zod)
  src/logger.ts                   createLogger(config)
  src/http/app.ts                 createApp(deps) → express app
  src/http/cors.ts                parseOrigins(), corsOptions()
  src/socket/server.ts            createSocketServer(httpServer, deps) → io
  src/socket/handlers/timeSync.ts registerTimeSync(namespace, deps)
  src/infra/redis.ts              createRedis(url, password, logger)
  src/infra/mongo.ts              connectMongo(uri, logger)
  src/shutdown.ts                 createShutdown(deps)
  src/index.ts                    wiring (only file without unit tests)
  test/helpers/startInstance.ts   boots an in-process instance for tests
  test/*.test.ts
apps/web/
  package.json, tsconfig.json, vite.config.ts, vitest.config.ts, index.html, vercel.json, .env.example
  src/main.tsx, src/App.tsx
  src/config.ts                   reads VITE_API_URL / VITE_SOCKET_URL
  src/store/index.ts              configureStore
  src/store/connectionSlice.ts
  src/socket/client.ts            createSocket(url) singleton factory
  src/socket/middleware.ts        socketMiddleware(createSocketFn)
  src/pages/StatusPage.tsx
  src/index.css                   @import "tailwindcss"
  test/*.test.ts(x)
Dockerfile, .dockerignore
infra/
  docker-compose.prod.yml, Caddyfile, redis.conf, .env.production.example
  scripts/deploy.sh, scripts/rollback.sh
.github/workflows/ci.yml, .github/workflows/release.yml
```

---

### Task 1: Monorepo scaffold, tooling, local services

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.js`, `.prettierrc.json`, `.prettierignore`, `.husky/pre-commit`, `.nvmrc`, `.gitleaks.toml`, `docker-compose.yml`
- Modify: `.gitignore` (add `.turbo/`, `*.tsbuildinfo`, `playwright-report/`, `test-results/`, `loadtest/results/`)

**Interfaces:**
- Produces root scripts used by every later task and CI: `pnpm lint` (eslint .), `pnpm format:check` (prettier --check .), `pnpm typecheck` (`pnpm -r typecheck`), `pnpm test` (`pnpm -r test`), `pnpm build` (`pnpm -r build`), `pnpm dev` (`pnpm -r --parallel dev`).
- Each workspace package must define `typecheck` (`tsc --noEmit`), `test` (`vitest run`), and where relevant `build` and `dev`.

- [ ] **Step 1:** Create root `package.json` (`"private": true`, `"type": "module"`, `packageManager`, `engines`, scripts above, `lint-staged`: `*.{ts,tsx,js}` → `eslint --fix`, `*.{ts,tsx,js,json,md,yml,yaml,css}` → `prettier --write`) and `pnpm-workspace.yaml` (`packages: [apps/*, packages/*]`).
- [ ] **Step 2:** `tsconfig.base.json`: `target ES2023`, `module/moduleResolution NodeNext` (web overrides to `Bundler`), `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes: false`, `skipLibCheck`, `isolatedModules`, `verbatimModuleSyntax`.
- [ ] **Step 3:** `eslint.config.js` (flat): `@eslint/js` recommended + `typescript-eslint` `recommendedTypeChecked` with `projectService: true`; `eslint-plugin-react-hooks` recommended for `apps/web/**`; ignores `**/dist`, `**/coverage`, `**/*.config.*`. `.prettierrc.json`: `singleQuote: true`, `printWidth: 100`, `trailingComma: all`.
- [ ] **Step 4:** `pnpm add -Dw typescript@~6.0.3 eslint@^10 @eslint/js typescript-eslint eslint-plugin-react-hooks globals prettier husky lint-staged @types/node@^24 vitest@^5` then `pnpm exec husky init` and set `.husky/pre-commit` to `pnpm exec lint-staged`.
- [ ] **Step 5:** `docker-compose.yml`: services `redis` (`redis:8.6-alpine`, `127.0.0.1:6379:6379`, `--appendonly yes`, healthcheck `redis-cli ping`, volume `redis-data:/data`) and `mongo` (`mongo:8`, `127.0.0.1:27017:27017`, healthcheck `mongosh --quiet --eval "db.runCommand({ping:1}).ok"`, volume `mongo-data:/data/db`). Ports bound to 127.0.0.1 only.
- [ ] **Step 6: Verify**
  Run: `docker compose up -d && docker compose ps`
  Expected: `redis` and `mongo` both `(healthy)` within 30 s.
  Run: `pnpm lint && pnpm format:check`
  Expected: both exit 0.
- [ ] **Step 7: Commit**
```bash
git add -A && git commit -m "chore: pnpm monorepo scaffold, lint/format tooling, local redis+mongo"
```

---

### Task 2: `packages/shared` — protocol contract and clock math

**Files:**
- Create: `packages/shared/package.json` (name `@quizarena/shared`, `exports: { ".": "./src/index.ts" }`, deps `zod@^4`), `tsconfig.json`, `vitest.config.ts`, `src/index.ts`, `src/protocol.ts`, `src/clock.ts`, `src/health.ts`
- Test: `packages/shared/test/protocol.test.ts`, `packages/shared/test/clock.test.ts`

**Interfaces — Produces:**
```ts
// protocol.ts
export const PROTOCOL_VERSION = 1;
export const ErrorCode = { BAD_REQUEST:'BAD_REQUEST', UNAUTHORIZED:'UNAUTHORIZED', FORBIDDEN:'FORBIDDEN',
  NOT_FOUND:'NOT_FOUND', RATE_LIMITED:'RATE_LIMITED', PROTOCOL_MISMATCH:'PROTOCOL_MISMATCH', INTERNAL:'INTERNAL' } as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];
export type Ack<T> = { ok: true; data: T } | { ok: false; code: ErrorCode; message: string };
export const HandshakeAuthSchema: z.ZodType<{ v: number }>;
export const TimeSyncRequestSchema: z.ZodType<{ t0: number }>;           // finite number
export type TimeSyncResponse = { serverNow: number; instance: string };
export interface PlayClientToServerEvents {
  'time:sync': (payload: { t0: number }, ack: (res: Ack<TimeSyncResponse>) => void) => void;
}
export interface PlayServerToClientEvents {}   // grows in Phase 3
export const NAMESPACES = { play: '/play', host: '/host' } as const;
// clock.ts
export type ClockSample = { t0: number; serverNow: number; t1: number };   // client send, server time, client receive
export function sampleOffset(s: ClockSample): { offsetMs: number; rttMs: number };
export function bestOffset(samples: ClockSample[]): { offsetMs: number; rttMs: number } | null;
// health.ts
export type HealthResponse = { status: 'ok'; instance: string; version: string };
export type ReadyResponse = { status: 'ready' | 'not_ready'; redis: 'ok' | 'down'; mongo: 'ok' | 'down'; instance: string };
```

- [ ] **Step 1: Write failing tests**
  - `clock.test.ts`:
    - `sampleOffset({t0:1000, serverNow:5050, t1:1100})` → `{ rttMs: 100, offsetMs: 4000 }` (offset = serverNow − (t0 + rtt/2)).
    - `bestOffset` picks the sample with the lowest RTT: given RTTs 300, 40, 120 → returns the 40 ms sample's offset.
    - `bestOffset([])` → `null`.
  - `protocol.test.ts`:
    - `TimeSyncRequestSchema.safeParse({t0: 123}).success === true`; `({t0:'x'})`, `({})`, `({t0: Infinity})`, `('x')` → `false`.
    - `HandshakeAuthSchema.safeParse({v:1}).success === true`; `({})` → `false`.
- [ ] **Step 2:** Run `pnpm --filter @quizarena/shared test` → FAIL (modules missing).
- [ ] **Step 3:** Implement the interfaces above (`z.number().finite()` for `t0`; `z.object({ v: z.number().int() })`).
- [ ] **Step 4:** Run `pnpm --filter @quizarena/shared test && pnpm --filter @quizarena/shared typecheck` → PASS.
- [ ] **Step 5: Commit** `git add packages/shared && git commit -m "feat(shared): protocol v1 contract, ack type, clock-offset math"`

---

### Task 3: Server config, logger, HTTP app (`/health`, `/ready`, CORS, `X-Instance`)

**Files:**
- Create: `apps/server/package.json` (name `server`; deps: `express@^5 cors helmet pino pino-http ioredis@^6 mongoose@^9 socket.io@~4.8 @socket.io/redis-adapter@^8 zod@^4 @quizarena/shared@workspace:*`; devDeps: `tsx tsup@^9 supertest @types/express @types/cors @types/supertest socket.io-client@~4.8`; scripts `dev: tsx watch --env-file=.env src/index.ts`, `build: tsup`, `start: node dist/index.js`, `test: vitest run`, `typecheck: tsc --noEmit`), `tsconfig.json`, `vitest.config.ts` (coverage v8, `include: ['src/**']`, `exclude: ['src/index.ts']`), `.env.example` (all server vars from PLAN.md §6, empty secrets)
- Create: `src/config.ts`, `src/logger.ts`, `src/http/cors.ts`, `src/http/app.ts`
- Test: `apps/server/test/config.test.ts`, `test/cors.test.ts`, `test/app.test.ts`

**Interfaces — Produces:**
```ts
// config.ts
export type Config = {
  nodeEnv: 'development'|'test'|'production'; port: number; instanceId: string; gitSha: string;
  mongodbUri: string; redisUrl: string; redisPassword: string | undefined;
  corsOrigins: string[]; trustProxy: number; logLevel: string; metricsToken: string;
};
export function loadConfig(env: NodeJS.ProcessEnv): Config;   // throws ConfigError listing every bad variable by name
export class ConfigError extends Error {}
// cors.ts
export function parseOrigins(raw: string): string[];          // split ',', trim, strip trailing '/', drop empties
// app.ts
export type ReadinessProbe = { redis: () => Promise<boolean>; mongo: () => Promise<boolean> };
export function createApp(deps: { config: Config; logger: Logger; readiness: ReadinessProbe }): express.Express;
```
Env mapping: `PORT` (default 3000), `INSTANCE_ID` (default `os.hostname()`), `GIT_SHA` (default `dev`), `MONGODB_URI` (required), `REDIS_URL` (required), `REDIS_PASSWORD` (optional, empty → undefined), `CORS_ORIGIN` (required), `TRUST_PROXY` (default 0), `LOG_LEVEL` (default `info`), `METRICS_TOKEN` (required in production, default `dev` otherwise). Unknown vars are ignored (the production `.env` also holds compose-only vars).

- [ ] **Step 1: Write failing tests**
  - `config.test.ts`: valid env → typed `Config` with defaults applied; missing `MONGODB_URI` and `REDIS_URL` → throws `ConfigError` whose message contains both `MONGODB_URI` and `REDIS_URL`; `NODE_ENV=production` without `METRICS_TOKEN` → throws mentioning `METRICS_TOKEN`; `PORT=abc` → throws mentioning `PORT`.
  - `cors.test.ts`: `parseOrigins('https://a.vercel.app/')` → `['https://a.vercel.app']`; `parseOrigins(' http://localhost:5173 , https://x.sslip.io ')` → both trimmed; `parseOrigins('')` → `[]`.
  - `app.test.ts` (Supertest, fake `readiness`):
    - `GET /health` → 200, body `{status:'ok', instance:'test-1', version:'abc123'}`, header `x-instance: test-1`.
    - `GET /ready` with both probes `true` → 200 `{status:'ready', redis:'ok', mongo:'ok', instance:'test-1'}`.
    - `GET /ready` with redis probe `false` → 503 `{status:'not_ready', redis:'down', mongo:'ok', …}`; a probe that **throws** is treated as `down` (still 503, no 500).
    - `GET /health` with `Origin: https://app.test` (allowed) → `access-control-allow-origin: https://app.test` and `access-control-allow-credentials: true`; with `Origin: https://evil.test` → no `access-control-allow-origin` header.
    - `GET /nope` → 404 JSON `{ok:false, code:'NOT_FOUND', message}`.
- [ ] **Step 2:** `pnpm --filter server test` → FAIL.
- [ ] **Step 3:** Implement. `createApp`: `app.set('trust proxy', config.trustProxy)`, `helmet()`, `cors({ origin: (o, cb) => cb(null, !o || origins.includes(o) ? o ?? false : false), credentials: true, methods: ['GET','POST','PATCH','DELETE'] })` — requests with no `Origin` (curl, health checks) get no CORS headers and are allowed; `X-Instance` middleware first; `pino-http` with `customProps` adding `instance`; JSON 404 + error handler returning `{ok:false, code:'INTERNAL'}` without stack traces in production. `logger.ts`: `pino({ level, base: { instance } })`.
- [ ] **Step 4:** `pnpm --filter server test && pnpm --filter server typecheck` → PASS.
- [ ] **Step 5: Commit** `git add apps/server && git commit -m "feat(server): env config, logger, http app with health/ready and CORS"`

---

### Task 4: Socket.io server — Redis adapter, protocol check, `time:sync`

**Files:**
- Create: `apps/server/src/infra/redis.ts`, `src/socket/server.ts`, `src/socket/handlers/timeSync.ts`, `test/helpers/startInstance.ts`
- Test: `apps/server/test/socket.test.ts`, `test/redis.test.ts`

**Interfaces:**
- Consumes: `PROTOCOL_VERSION`, `HandshakeAuthSchema`, `TimeSyncRequestSchema`, `Ack`, `PlayClientToServerEvents`, `NAMESPACES` (Task 2); `Config`, `Logger`, `createApp` (Task 3).
- Produces:
```ts
// infra/redis.ts
export function createRedis(url: string, password: string | undefined, logger: Logger): Redis;
//   attaches an 'error' listener that logs at warn (never throws); maxRetriesPerRequest: null (BullMQ-compatible)
// socket/server.ts
export function createSocketServer(httpServer: http.Server, deps: {
  config: Config; logger: Logger; pub: Redis; sub: Redis; now?: () => number;
}): Server;
//   transports ['websocket'], cors { origin: config.corsOrigins, credentials: true }, pingInterval 25000, pingTimeout 20000,
//   adapter createAdapter(pub, sub), middleware on /play rejects bad/missing auth.v with Error('PROTOCOL_MISMATCH')
// socket/handlers/timeSync.ts
export function registerTimeSync(socket: Socket, deps: { instanceId: string; now: () => number }): void;
//   valid → ack({ok:true, data:{serverNow: now(), instance}}); invalid payload → ack({ok:false, code:'BAD_REQUEST', message});
//   missing/non-function ack → ignore silently
// test/helpers/startInstance.ts
export async function startInstance(opts: { instanceId: string; redisUrl: string }): Promise<{
  url: string; io: Server; close: () => Promise<void>;
}>;   // listens on port 0; real Redis from docker-compose.yml (REDIS_URL env or redis://127.0.0.1:6379); readiness probes faked (no Mongo needed)
```

- [ ] **Step 1: Write failing tests** (`socket.test.ts`, real Redis; two instances `A` and `B` started in `beforeAll`)
  - `connects with v=1 and time:sync returns server time and instance`: client to `B/play` with `{transports:['websocket'], auth:{v:1}}` → `emitWithAck('time:sync',{t0:Date.now()})` resolves `{ok:true, data:{instance:'B', serverNow: <number within ±1000 ms of Date.now()>}}`.
  - `rejects wrong protocol version`: `auth:{v:999}` → `connect_error` with `message === 'PROTOCOL_MISMATCH'`; `auth` omitted → same.
  - `malformed time:sync gets BAD_REQUEST`: payload `'x'` → `{ok:false, code:'BAD_REQUEST'}`; emitting without an ack callback doesn't crash the server (a following valid `time:sync` still succeeds).
  - `long-polling is refused`: client with `transports:['polling']` never connects (expect `connect_error` within 2 s).
  - `adapter spans instances`: one client on A, one on B → `await A.io.of('/play').fetchSockets()` has length 2.
  - `redis.test.ts`: `createRedis('redis://127.0.0.1:1', undefined, logger)` emits an error that is logged via `logger.warn` and the process doesn't throw (wait 300 ms, assert warn called, then `disconnect()`).
- [ ] **Step 2:** `pnpm --filter server test` → new tests FAIL.
- [ ] **Step 3:** Implement the interfaces. The `/host` namespace is not created yet (Phase 2 adds it with auth).
- [ ] **Step 4:** `pnpm --filter server test` → PASS (Redis must be up: `docker compose up -d redis`).
- [ ] **Step 5: Commit** `git add apps/server && git commit -m "feat(server): socket.io with redis adapter, protocol check, time:sync"`

---

### Task 5: Mongo connection, process wiring, graceful shutdown

**Files:**
- Create: `apps/server/src/infra/mongo.ts`, `src/shutdown.ts`, `src/index.ts`, `tsup.config.ts`
- Test: `apps/server/test/shutdown.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 3–4.
- Produces:
```ts
// infra/mongo.ts
export async function connectMongo(uri: string, logger: Logger): Promise<typeof mongoose>;   // maxPoolSize 10, serverSelectionTimeoutMS 5000
export async function mongoReady(): Promise<boolean>;   // mongoose.connection.readyState === 1 && admin ping ok
// shutdown.ts
export function createShutdown(deps: {
  logger: Logger;
  steps: Array<{ name: string; run: () => Promise<void> }>;   // run in order; a failing step is logged and the next still runs
  hardTimeoutMs: number;                                       // 15000 in production
  exit: (code: number) => void;
}): () => Promise<void>;   // idempotent: second call returns the same promise
```
`index.ts` order: `loadConfig(process.env)` (on `ConfigError`: print message, `exit(1)`) → logger → redis pub/sub → `connectMongo` (failure logged, not fatal — `/ready` reports it) → `createApp` with readiness `{ redis: () => pub.ping().then(r => r === 'PONG'), mongo: mongoReady }` → `http.createServer(app)` → `createSocketServer` → `listen(port)`. Shutdown steps in order: `http-stop-accepting` (`server.close()` without awaiting full drain), `socket.io` (`io.close()` — disconnects clients so they reconnect elsewhere), `redis` (`pub.quit(); sub.quit()`), `mongo` (`mongoose.disconnect()`). Wire `SIGTERM` and `SIGINT`. `process.on('unhandledRejection')` → log error (don't exit).
`tsup.config.ts`: entry `src/index.ts`, `format: ['esm']`, `platform: 'node'`, `target: 'node24'`, `noExternal: ['@quizarena/shared']` (bundles the TS source), other deps external.

- [ ] **Step 1: Write failing tests** (`shutdown.test.ts`, fake timers)
  - runs steps in the given order, then calls `exit(0)`.
  - a step that rejects is logged (`logger.error` called with the step name) and later steps still run; final `exit(0)`.
  - a step that never resolves → after `hardTimeoutMs` `exit(1)` is called exactly once.
  - calling the returned function twice runs each step once.
- [ ] **Step 2:** `pnpm --filter server test` → FAIL.
- [ ] **Step 3:** Implement `mongo.ts`, `shutdown.ts`, `index.ts`, `tsup.config.ts`.
- [ ] **Step 4: Verify**
  Run: `pnpm --filter server test && pnpm --filter server build`
  Expected: PASS; `apps/server/dist/index.js` exists.
  Run (with local compose up): `cp apps/server/.env.example apps/server/.env` (fill local values), `pnpm --filter server dev`, then `curl -s localhost:3000/ready`
  Expected: `{"status":"ready","redis":"ok","mongo":"ok","instance":"local-1"}`. `docker compose stop redis` → `/ready` 503 with `redis:"down"`, `/health` still 200, server process still running. `docker compose start redis` → `/ready` back to 200. `Ctrl+C` → log lines for each shutdown step, exit within 2 s.
- [ ] **Step 5: Commit** `git add apps/server && git commit -m "feat(server): mongo readiness, process wiring, graceful shutdown"`

---

### Task 6: Web status page

**Files:**
- Create: `apps/web/package.json` (name `web`; deps `react@^19 react-dom@^19 @reduxjs/toolkit@^2 react-redux socket.io-client@~4.8 @quizarena/shared@workspace:*`; devDeps `vite@^8 @vitejs/plugin-react tailwindcss@^4 @tailwindcss/vite @testing-library/react jsdom @types/react @types/react-dom`; scripts `dev: vite`, `build: tsc --noEmit && vite build`, `preview: vite preview`, `test: vitest run`, `typecheck: tsc --noEmit`), `tsconfig.json` (`moduleResolution: Bundler`, `jsx: react-jsx`, `lib: [DOM, ES2023]`), `vite.config.ts`, `vitest.config.ts` (`environment: jsdom`), `index.html`, `vercel.json`, `.env.example`
- Create: `src/main.tsx`, `src/App.tsx`, `src/config.ts`, `src/index.css`, `src/store/index.ts`, `src/store/connectionSlice.ts`, `src/socket/client.ts`, `src/socket/middleware.ts`, `src/pages/StatusPage.tsx`
- Test: `apps/web/test/connectionSlice.test.ts`, `test/middleware.test.ts`, `test/StatusPage.test.tsx`

**Interfaces:**
- Consumes: `PROTOCOL_VERSION`, `NAMESPACES`, `bestOffset`, `ClockSample`, `Ack`, `TimeSyncResponse`, `PlayClientToServerEvents` (Task 2).
- Produces:
```ts
// connectionSlice.ts
export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';
export type ConnectionState = { status: ConnectionStatus; instance: string | null; rttMs: number | null;
  offsetMs: number | null; lastError: string | null; samples: ClockSample[] };   // keep last 5 samples
export const connectionActions: { connectRequested(); connected(); disconnected(reason: string);
  reconnecting(); syncSampled(p: { sample: ClockSample; instance: string }); failed(message: string) };
// socket/client.ts
export type PlaySocket = Socket<PlayServerToClientEvents, PlayClientToServerEvents>;
export function createPlaySocket(baseUrl: string): PlaySocket;   // io(`${baseUrl}/play`, {transports:['websocket'], auth:{v:PROTOCOL_VERSION}, withCredentials:true})
// socket/middleware.ts
export function socketMiddleware(create: (url: string) => PlaySocket, opts: { url: string; syncEveryMs: number }): Middleware;
//   on connectRequested: create + connect; on 'connect': dispatch connected, run 5 quick syncs then one every syncEveryMs (5000);
//   uses socket.timeout(3000).emitWithAck; skips a tick when !socket.connected; on 'disconnect': dispatch disconnected + stop timer;
//   socket.io manager 'reconnect_attempt' → reconnecting; 'connect_error' with message PROTOCOL_MISMATCH → failed('PROTOCOL_MISMATCH')
```
`vercel.json`: `{ "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }] }`. `config.ts` reads `import.meta.env.VITE_SOCKET_URL` (default `http://localhost:3000`).

- [ ] **Step 1: Write failing tests**
  - `connectionSlice.test.ts`: `syncSampled` with RTTs 200 then 50 → `rttMs 50`, `offsetMs` from the 50 ms sample, `instance` set; 7 samples → only last 5 kept; `disconnected('transport close')` → `status 'reconnecting'`; `disconnected('io client disconnect')` → `status 'idle'`; `failed('PROTOCOL_MISMATCH')` → `status 'error'`, `lastError 'PROTOCOL_MISMATCH'`.
  - `middleware.test.ts` (fake socket object built on an `EventEmitter` with `connected`, `connect()`, `timeout().emitWithAck`): after `connect` event, 5 `time:sync` calls happen; while `connected === false` the interval tick emits nothing; on `disconnect` the timer stops (advance fake timers 20 s → no more emits); a rejected/timed-out `emitWithAck` doesn't throw and doesn't add a sample.
  - `StatusPage.test.tsx`: with store state `{status:'connected', instance:'server-2', rttMs:42}` renders text `Connected`, `server-2`, `42 ms`; with `reconnecting` renders `Reconnecting…` in an element with `role="status"`; with `error/PROTOCOL_MISMATCH` renders `A new version is available — refresh`.
- [ ] **Step 2:** `pnpm --filter web test` → FAIL.
- [ ] **Step 3:** Implement. `StatusPage`: title "QuizArena — connection check", status pill (green/amber/red, text not colour-only), instance, RTT, clock offset, a "Reconnect" button (dispatches `connectRequested`); mobile-first layout with Tailwind; `role="status"` + `aria-live="polite"` on the status line.
- [ ] **Step 4: Verify**
  Run: `pnpm --filter web test && pnpm --filter web build`
  Expected: PASS; `apps/web/dist/index.html` exists.
  Run: server from Task 5 in one terminal, `pnpm --filter web dev` in another, open `http://localhost:5173`
  Expected: `Connected`, instance `local-1`, RTT a few ms. Stop the server → `Reconnecting…`; start it → `Connected` again.
- [ ] **Step 5: Commit** `git add apps/web && git commit -m "feat(web): connection status page with clock sync over websocket"`

---

### Task 7: Production Docker image

**Files:**
- Create: `Dockerfile`, `.dockerignore`

**Interfaces:**
- Produces image contract used by Task 8 and CI: listens on `PORT` (3000), user `node`, `ENV GIT_SHA`, `HEALTHCHECK` on `/health`, entry `node dist/index.js`, reads all config from env.

Stages:
1. `base`: `node:24-slim`, `corepack enable`, `WORKDIR /repo`.
2. `deps`: copy `pnpm-lock.yaml pnpm-workspace.yaml package.json` + each workspace `package.json` → `pnpm fetch` → copy source of `packages/shared` and `apps/server` → `pnpm install --offline --frozen-lockfile --filter server...`.
3. `build`: `pnpm --filter server build` → `pnpm --filter server deploy --prod --legacy /out` (prod node_modules only) and copy `apps/server/dist` to `/out/dist`.
4. `runtime`: `node:24-slim`, `ENV NODE_ENV=production`, `ARG GIT_SHA=dev` → `ENV GIT_SHA=$GIT_SHA`, `WORKDIR /app`, `COPY --from=build --chown=node:node /out .`, `USER node`, `EXPOSE 3000`, `HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]`, `CMD ["node","dist/index.js"]`.

`.dockerignore`: `**/node_modules`, `**/dist`, `**/coverage`, `**/.env*`, `!**/.env.example`, `apps/web`, `e2e`, `loadtest`, `.git`, `*.pem`, `**/test`.

- [ ] **Step 1: Build**
  Run: `docker build --build-arg GIT_SHA=$(git rev-parse HEAD) -t quizarena-server:local .`
  Expected: success.
- [ ] **Step 2: Check size and user**
  Run: `docker run --rm --user root --entrypoint du quizarena-server:local -sxb /` and `docker image inspect quizarena-server:local --format '{{.Config.User}}'`
  Expected: ≤ 270000000 bytes (`.Size` from `inspect` is not the unpacked size with Docker's containerd store), user `node`.
- [ ] **Step 3: Smoke test** (local compose up)
  Run: `docker run --rm -d --name qa-smoke --network host -e MONGODB_URI=mongodb://127.0.0.1:27017/quizarena -e REDIS_URL=redis://127.0.0.1:6379 -e CORS_ORIGIN=http://localhost:5173 -e INSTANCE_ID=docker-1 -e PORT=3100 -e METRICS_TOKEN=x quizarena-server:local && sleep 15 && curl -s localhost:3100/health && docker inspect -f '{{.State.Health.Status}}' qa-smoke && docker stop qa-smoke`
  Expected: `{"status":"ok","instance":"docker-1","version":"<sha>"}`, then `healthy`; `docker stop` returns in < 3 s (graceful shutdown on SIGTERM).
- [ ] **Step 4: Commit** `git add Dockerfile .dockerignore && git commit -m "build: multi-stage non-root server image"`

---

### Task 8: `infra/` — production compose, Caddy, Redis, deploy scripts

**Files:**
- Create: `infra/docker-compose.prod.yml`, `infra/Caddyfile` (exactly the content in DEPLOYMENT.md §5.3), `infra/redis.conf`, `infra/.env.production.example` (every key from DEPLOYMENT.md §5.2, values empty except non-secret defaults), `infra/scripts/deploy.sh`, `infra/scripts/rollback.sh`

**Interfaces:**
- Consumes: image contract (Task 7); env names (PLAN.md §6, DEPLOYMENT.md §5.2).
- Produces (DEPLOYMENT.md §5, §7, §9 rely on these exact names): Compose project name `quizarena`; services `caddy`, `redis`, `server-1`, `server-2`; volumes `redis-data`, `caddy-data`, `caddy-config` (so the Redis volume is `quizarena_redis-data`); `./deploy.sh <sha>`, `./rollback.sh`, `deploy-history.log` lines `"<ISO date> <old> -> <new>"`.

`docker-compose.prod.yml`:
- `x-server` anchor: `image: ${ECR_REGISTRY}/quizarena-server:${IMAGE_TAG}`, `restart: unless-stopped`, `init: true`, `env_file: .env`, `mem_limit: 450m`, `stop_grace_period: 20s`, `depends_on: { redis: { condition: service_healthy } }`.
- `server-1` / `server-2`: `<<: *server` + `environment: { INSTANCE_ID: server-N, NODE_OPTIONS: --max-old-space-size=320 }`. No `ports`.
- `redis`: `redis:8.6-alpine`, `command: ["redis-server","/usr/local/etc/redis/redis.conf","--requirepass","${REDIS_PASSWORD}"]`, volumes `redis-data:/data` + `./redis.conf:/usr/local/etc/redis/redis.conf:ro`, `mem_limit: 256m`, healthcheck `["CMD-SHELL","REDISCLI_AUTH=$$REDIS_PASSWORD redis-cli ping | grep PONG"]` with `environment: { REDIS_PASSWORD: ${REDIS_PASSWORD} }`. No `ports`.
- `caddy`: `caddy:2.11-alpine`, `ports: ["80:80","443:443"]`, volumes `./Caddyfile:/etc/caddy/Caddyfile:ro`, `caddy-data:/data`, `caddy-config:/config`, `environment: { API_DOMAIN: ${API_DOMAIN}, ACME_EMAIL: ${ACME_EMAIL} }`, `mem_limit: 96m`, `restart: unless-stopped`.

`redis.conf`: `appendonly yes`, `appendfsync everysec`, `maxmemory 200mb`, `maxmemory-policy noeviction`, `save ""` (AOF only), `protected-mode no` (only reachable on the compose network).

`deploy.sh` (bash, `set -euo pipefail`, runs from its own directory): usage error without an argument; reads current `IMAGE_TAG` from `.env`; rewrites it; `docker compose pull server-1 server-2`; for each of `server-1`, `server-2`: `docker compose up -d --no-deps $svc`, poll `docker inspect -f '{{.State.Health.Status}}'` every 2 s up to 60 s; on timeout restore the old tag, `docker compose up -d --no-deps server-1 server-2`, exit 1; on success append to `deploy-history.log`. `rollback.sh`: takes the `<old>` of the last history line and runs `./deploy.sh <old>`; errors clearly if the history is empty.

- [ ] **Step 1: Lint scripts**
  Run: `docker run --rm -v "$PWD/infra/scripts:/mnt:Z" koalaman/shellcheck:stable /mnt/deploy.sh /mnt/rollback.sh`
  Expected: no findings. (`:Z` because this bind mount runs under SELinux on Fedora.)
- [ ] **Step 2: Validate compose**
  Run: `cd infra && cp .env.production.example .env.localtest && sed -i 's/^ECR_REGISTRY=.*/ECR_REGISTRY=local/; s/^IMAGE_TAG=.*/IMAGE_TAG=t1/; s/^API_DOMAIN=.*/API_DOMAIN=localhost/; s/^REDIS_PASSWORD=.*/REDIS_PASSWORD=localtestpw/; s|^MONGODB_URI=.*|MONGODB_URI=mongodb://mongo:27017/quizarena|; s|^CORS_ORIGIN=.*|CORS_ORIGIN=http://localhost:5173|; s/^METRICS_TOKEN=.*/METRICS_TOKEN=x/' .env.localtest && docker compose --env-file .env.localtest -f docker-compose.prod.yml config >/dev/null`
  Expected: exit 0. (`.env.localtest` is gitignored by the `.env.*` rule.)
- [ ] **Step 3: Full local run of the production stack** — tag the Task 7 image as `local/quizarena-server:t1`, copy `.env.localtest` to `infra/.env` (compose's `env_file: .env`), add a gitignored `infra/docker-compose.localtest.yml` override that adds a `mongo: { image: mongo:8 }` service (stands in for Atlas on the compose network), `docker compose -f docker-compose.prod.yml -f docker-compose.localtest.yml up -d`.
  Expected: `docker compose ps` all healthy; `for i in 1 2 3 4 5 6; do curl -sk https://localhost/health; echo; done` shows both `server-1` and `server-2` (Caddy uses its internal CA for `localhost`); `docker compose restart server-1` while looping curl → every request still 200.
- [ ] **Step 4: Deploy/rollback dry run** — tag the same image as `local/quizarena-server:t2`; from `infra/`: `./scripts/deploy.sh t2` → history line `t1 -> t2`, both replicas healthy; `./scripts/rollback.sh` → `IMAGE_TAG=t1` in `.env`. Then `docker compose ... down -v` and delete `infra/.env`.
- [ ] **Step 5: Commit** `git add infra && git commit -m "feat(infra): production compose, caddy, redis config, deploy and rollback scripts"`

---

### Task 9: CI and release workflows

**Files:**
- Create: `.github/workflows/ci.yml`, `.github/workflows/release.yml`

**Interfaces:**
- Consumes: root scripts (Task 1), Dockerfile (Task 7), repo variables `AWS_ROLE_ARN`, `AWS_REGION`, `ECR_REPOSITORY` (DEPLOYMENT.md §2.4).
- Produces: workflow names `CI` and `release` (DEPLOYMENT.md §2.5 refers to "release"); image `${registry}/quizarena-server:${sha}`.

`ci.yml` — `on: pull_request` and `push: branches: [main]`; `concurrency` per ref with cancel-in-progress; job `check` on `ubuntu-24.04`, `permissions: contents: read`; services `redis:8.6-alpine` (port 6379, health `redis-cli ping`) and `mongo:8` (port 27017); steps: checkout → `pnpm/action-setup` (version from `packageManager`) → `actions/setup-node` (node 24, cache pnpm) → `pnpm install --frozen-lockfile` → `pnpm lint` → `pnpm format:check` → `pnpm typecheck` → `pnpm test` (env `REDIS_URL=redis://localhost:6379`, `MONGODB_URI=mongodb://localhost:27017/quizarena-test`) → `pnpm build` → gitleaks (`gitleaks/gitleaks-action` or the `zricethezav/gitleaks` container with `detect --source . --no-banner`).

`release.yml` — `on: workflow_run: { workflows: [CI], types: [completed], branches: [main] }` and `workflow_dispatch`; job `push-image` with `if: github.event_name == 'workflow_dispatch' || github.event.workflow_run.conclusion == 'success'`, `runs-on: ubuntu-24.04-arm`, `permissions: { id-token: write, contents: read }`; steps: checkout at `${{ github.event.workflow_run.head_sha || github.sha }}` → `aws-actions/configure-aws-credentials` (`role-to-assume: ${{ vars.AWS_ROLE_ARN }}`, `aws-region: ${{ vars.AWS_REGION }}`) → `aws-actions/amazon-ecr-login` → `docker/setup-buildx-action` → `docker/build-push-action` (`platforms: linux/arm64`, `push: true`, `tags: <registry>/${{ vars.ECR_REPOSITORY }}:<sha>`, `build-args: GIT_SHA=<sha>`, `cache-from/to: type=gha`). Pin each action to its current major version tag.

- [ ] **Step 1: Lint workflows**
  Run: `docker run --rm -v "$PWD:/repo:Z" --workdir /repo rhysd/actionlint:latest -color`
  Expected: no findings.
- [ ] **Step 2: Commit** `git add .github && git commit -m "ci: lint/typecheck/test/build on PRs; arm64 image to ECR via OIDC on main"`
- [ ] **Step 3 (after the user creates the GitHub repo and pushes):** Actions → `CI` green on `main`; `release` runs after it. It fails at "Configure AWS credentials" until DEPLOYMENT.md §2 is done — expected, re-run after.

---

### Task 10: [USER] Deploy the skeleton (DEPLOYMENT.md §1–§8)

Not code — the user follows the guide. Claude supports with troubleshooting and updates the guide if reality differs (keep DEPLOYMENT.md in sync in the same change).

- [ ] §1 account safety (MFA, billing access, IAM admin + MFA, Mumbai, both budgets with credits excluded, Free Tier alerts)
- [ ] Create public GitHub repo `<gh-user>/quizarena`, `git remote add origin …`, `git push -u origin main`
- [ ] §2 ECR repo, lifecycle rule, OIDC provider + `github-actions-ecr-push` role, repo variables → `release` green, image tagged with the SHA in ECR
- [ ] §3 key pair, `quizarena-sg`, `quizarena-ec2-ecr-pull` role, launch t4g.small (**credit specification Standard**), Elastic IP, `ssh quizarena`
- [ ] §4 server setup (updates, Docker, log rotation, swap, unattended-upgrades, chrony, ECR helper → `docker pull` works, `/opt/quizarena`)
- [ ] §5.0 sslip.io hostname, §5.2 files + `.env`, §5.4 staging then real certificate
- [ ] §6 Atlas cluster, user, network access, `MONGODB_URI`, mongosh ping `{ ok: 1 }`
- [ ] §7 `docker compose up -d`, `/health` alternates instances, `/ready` all ok, raw WSS check
- [ ] §8.1 Vercel import (root `apps/web`, env vars) → set `CORS_ORIGIN`/`APP_URL` on the server to the Vercel production URL → `docker compose up -d server-1 server-2`

**Phase 1 acceptance (PLAN.md §5):** `https://<eip-with-dashes>.sslip.io/health` → 200 with a valid Let's Encrypt certificate; the Vercel production URL shows `Connected`, alternating `server-1`/`server-2` across reloads; CI green on `main`; ECR image tagged with the commit SHA. **Demo:** phone on mobile data → status page connected → `docker compose stop server-1` on EC2 → page shows `Reconnecting…` then `Connected` to `server-2` → `docker compose start server-1`.
