# Phase 2 — Auth and Quiz Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A host can register, stay logged in across reloads, and build, autosave, duplicate and publish a quiz with all three question types on the live site.

**Architecture:** `packages/shared` gains the zod contracts for auth and quizzes, including `publishProblems()`, which server and editor both use. The server gets an `/api` router built by `createApi()` and passed to the existing `createApp()`; refresh-token rotation lives in one `sessions` module, separate from HTTP. The web app gets React Router, an RTK Query slice with a single-flight refresh, and an editor whose state is a pure reducer plus an autosave hook.

**Tech Stack:** Existing stack, plus server: `argon2`, `jose` 6, `rate-limiter-flexible` 11, `cookie`; web: `react-router` 8 (declarative mode), `@testing-library/user-event` (dev).

**Spec:** `PLAN.md` (D2, D7, D9, D10, D12, D13, D17, §3.2, §4, §5 Phase 2, §6) and `DEPLOYMENT.md` (§5.2, §8.3, §9, §12).

## Global Constraints

- Full PLAN.md scope: nothing in Phase 2 is cut.
- Access JWT 15 min, cookie `access`, `Path=/`. Refresh token 7 days, opaque 32 random bytes, only its SHA-256 stored, cookie `refresh`, `Path=/api/auth`. Both `HttpOnly`, no `Domain`, `Secure` from `COOKIE_SECURE`, `SameSite` from `COOKIE_SAMESITE`.
- Must work cross-site with `COOKIE_SAMESITE=none; COOKIE_SECURE=true` (sslip.io API, vercel.app frontend). SameSite gives no CSRF protection there, so the Origin check is mandatory.
- State-changing `/api` requests need an `Origin` in `CORS_ORIGIN`; a missing Origin is rejected too. Request bodies must be `application/json`.
- Errors are `{ ok: false, code, message }`; successes return the resource directly (as `/health` does).
- Question: type `single|multi|tf`, 2–4 options (`tf`: exactly 2), time limit 5–120 s, points `0|500|1000|2000`. At most 50 questions per quiz.
- Another owner's quiz returns 404, the same as a missing one. Malformed ids return 404.
- Login limit 5/min per IP+email, stored in Redis so both replicas share it.
- Phase 2 sends no email and reads neither `RESEND_API_KEY` nor `APP_URL`.
- Server line coverage ≥ 70%, enforced by `pnpm test`.
- One commit per task on `phase2-auth-editor`. Never push. Never stage `claude-code-plan-prompt.md`; stage files by name, not `git add -A`.

## Decisions to approve

PLAN.md is silent on these, or needs an amendment. Approving this plan approves them.

1. **D9 amendment, 10 s grace window.** Host control and projector are two tabs sharing one refresh cookie. If both refresh at once, D9 as written treats the second as theft and logs the host out. Within 10 s of a token's rotation, presenting it again issues another token in the same family. After 10 s, reuse revokes the family as before. Cost: a stolen token replayed inside those 10 s goes undetected. To reject this, set `REFRESH_GRACE_MS = 0` and drop its test.
2. **Editing a published quiz.** It stays `published` while it is still complete, and moves back to `draft` when a save leaves it incomplete. So "published" always means playable, which Phase 3's `POST /api/games` relies on.
3. **Extra error codes:** `EMAIL_TAKEN` (409), `CONFLICT` (409, two simultaneous writes to one quiz), `QUIZ_INCOMPLETE` (422, with a `problems` array).
4. **Extra rate limits**, because argon2 is expensive: 60 logins/min per IP across all emails, and 20 registrations/hour per IP.
5. **`/` becomes the landing page** with "Host sign in"; the connection check moves to `/status`. The "Enter game code" box arrives in Phase 3, when it has somewhere to go. Past games appear on the dashboard in Phase 4.
6. **Two tabs editing the same quiz:** the last save wins.

## Review Focus

1. **Browser refuses the cookie** (Safari, or Chrome incognito, during the interim setup) → login returns 200 but no session exists. The login page says the browser blocked the sign-in cookie, instead of bouncing silently. Pinned in Task 5.
2. **Two tabs refresh at the same moment** → both stay logged in. Pinned in Task 2.
3. **Typing continues while an autosave is in flight** → the newer edits are neither overwritten by the response nor marked as saved. Pinned in Task 7.
4. **Leaving the editor within 3 s of an edit, then reopening it** → the edit is saved and visible. Pinned in Tasks 7 and 8.
5. **Network or API down on page load or refresh** → a retry message, not a logout. Pinned in Task 5.

---

## File Structure

```
packages/shared/src/auth.ts             register/login schemas, UserDto
packages/shared/src/quiz.ts             quiz schemas, DTOs, publishProblems()
apps/server/src/config.ts               + JWT, TTL and cookie settings
apps/server/src/models/{user,refreshToken,quiz}.ts
apps/server/src/auth/password.ts        argon2id hash/verify
apps/server/src/auth/accessToken.ts     sign/verify JWT; authenticate(cookieHeader)
apps/server/src/auth/sessions.ts        start / rotate / revoke refresh tokens
apps/server/src/auth/cookies.ts         set/clear/read cookies
apps/server/src/http/api.ts             createApi(): guards, routers
apps/server/src/http/errors.ts          HttpError, parseBody()
apps/server/src/http/middleware/{csrf,requireAuth,rateLimit}.ts
apps/server/src/http/routes/{auth,quizzes}.ts
apps/server/test/helpers/testApi.ts     app + own Mongo database per test file
apps/web/src/api/{baseQuery,api}.ts     refresh logic; RTK Query endpoints
apps/web/src/components/{RequireAuth,Field,Button}.tsx
apps/web/src/pages/{LandingPage,LoginPage,RegisterPage,DashboardPage,NewQuizPage,EditorPage}.tsx
apps/web/src/editor/{editorReducer,useAutosave}.ts
apps/web/src/editor/{QuestionList,QuestionEditorCard,QuizMetaForm,PublishBar}.tsx
```

---

### Task 1: Shared auth and quiz contracts

**Files:**
- Create: `packages/shared/src/auth.ts`, `packages/shared/src/quiz.ts`
- Modify: `packages/shared/src/index.ts`, `packages/shared/src/protocol.ts` (the three error codes)
- Test: `packages/shared/test/auth.test.ts`, `packages/shared/test/quiz.test.ts`

**Interfaces — Produces:**
```ts
// auth.ts
RegisterSchema  // { email: trimmed, lowercased, valid; password: 8–128; name: trimmed, 1–60 }
LoginSchema     // { email: same normalisation; password: 1–128 }
type UserDto = { id: string; email: string; name: string };
// quiz.ts
const QUIZ_LIMITS = { questions: 50, minOptions: 2, maxOptions: 4, title: 120, description: 500, questionText: 300, optionText: 120 } as const;
const TIME_LIMITS_SEC = [5, 10, 15, 20, 30, 45, 60, 90, 120] as const;   // the editor's select
const POINTS = [0, 500, 1000, 2000] as const;
type QuestionType = 'single' | 'multi' | 'tf';
type Question = { id: string; type: QuestionType; text: string; options: { id: string; text: string }[];
                  correctOptionIds: string[]; timeLimitSec: number; points: 0 | 500 | 1000 | 2000; imageUrl?: string };
QuestionSchema; CreateQuizSchema /* {title: 1–120, description?} */; UpdateQuizSchema /* {title?, description?, questions?} */
type QuizDto = { id: string; title: string; description: string; status: 'draft' | 'published';
                 questions: Question[]; createdAt: string; updatedAt: string };
type QuizSummaryDto = { id: string; title: string; status: QuizDto['status']; questionCount: number; updatedAt: string };
type PublishProblem = { questionId: string | null; message: string };    // null = the quiz itself
function publishProblems(quiz: Pick<QuizDto, 'title' | 'questions'>): PublishProblem[];
```
`QuestionSchema` accepts unfinished drafts (empty texts, no correct answer, empty title on update) but never inconsistent ones: ids match `/^[A-Za-z0-9_-]{1,36}$/` (safe as Redis hash fields and Mongo map keys in Phase 3 and 4), option and question ids are unique, `correctOptionIds` are unique and exist in `options`, `single`/`tf` have at most one correct id, `tf` has 2 options. `imageUrl` is https only (D13).

- [ ] **Step 1: Write failing tests**
  - `auth.test.ts`: `'  Ana@Example.COM '` parses to `ana@example.com`; passwords of 7 and 129 characters fail, 8 and 128 pass; a blank name fails.
  - `quiz.test.ts`, schema: a draft with empty text passes; each of these fails: duplicate option id, unknown correct id, two correct on `single`, 3 options on `tf`, 1 or 5 options, `timeLimitSec` 4 or 121, `points: 750`, id `a.b`, 51 questions, `imageUrl: 'http://x.test/a.png'`.
  - `quiz.test.ts`, `publishProblems`: a complete quiz with all three types → `[]`; and
```ts
expect(publishProblems({ title: ' ', questions: [] })).toEqual([
  { questionId: null, message: 'Add a title' },
  { questionId: null, message: 'Add at least one question' },
]);
expect(publishProblems({ title: 'T', questions: [{ ...single, text: ' ', correctOptionIds: [] }] })).toEqual([
  { questionId: single.id, message: 'Question 1: add the question text' },
  { questionId: single.id, message: 'Question 1: mark the correct answer' },
]);
// also: blank option → 'Question 1: fill in every option'
//       same option text twice, ignoring case and outer spaces → 'Question 1: options must be different'
```
- [ ] **Step 2:** `pnpm --filter @quizarena/shared test` → FAIL (modules not found).
- [ ] **Step 3:** Implement both modules and the error codes; re-export from `index.ts`.
- [ ] **Step 4:** Same command → PASS. `pnpm typecheck && pnpm lint` → exit 0.
- [ ] **Step 5:** Commit `feat(shared): auth and quiz contracts with publish validation`.

---

### Task 2: Sessions, tokens and passwords

**Files:**
- Create: `apps/server/src/models/user.ts`, `models/refreshToken.ts`, `auth/password.ts`, `auth/accessToken.ts`, `auth/sessions.ts`, `test/helpers/testDb.ts`
- Modify: `apps/server/src/config.ts`, `apps/server/package.json`, `apps/server/.env.example`, `test/config.test.ts`, `test/app.test.ts`, `test/logging.test.ts`, `test/helpers/startInstance.ts` (each needs `JWT_ACCESS_SECRET`)
- Test: `apps/server/test/password.test.ts`, `accessToken.test.ts`, `sessions.test.ts`

**Interfaces — Produces:**
```ts
// Config gains:
jwtAccessSecret: string;            // required in every environment, ≥ 32 characters
accessTokenTtlSec: number;          // from '15m'; format <integer><s|m|h|d>
refreshTokenTtlSec: number;         // from '7d'
cookieSecure: boolean;              // 'true' | 'false', default false
cookieSameSite: 'lax' | 'none';     // default 'lax'; 'none' without COOKIE_SECURE=true is a ConfigError
// password.ts
hashPassword(password: string): Promise<string>;                    // argon2id, m=19456 KiB, t=2, p=1
verifyPassword(hash: string | null, password: string): Promise<boolean>;  // null: verify a dummy hash, return false
// accessToken.ts
signAccessToken(userId: string, config: Config): Promise<string>;   // HS256, sub, iat, exp
verifyAccessToken(token: string, config: Config): Promise<string | null>;  // userId; HS256 only
// sessions.ts
const REFRESH_GRACE_MS = 10_000;
startSession(userId: string, ttlSec: number, now?: Date): Promise<string>;      // raw token, new family
rotateSession(token: string, ttlSec: number, now?: Date): Promise<{ userId: string; token: string } | null>;
revokeSession(token: string): Promise<void>;                        // revokes the family; unknown token is a no-op
// testDb.ts
useTestDb(name: string): void;   // connects to quizarena-test-<name>, awaits Model.init(), drops it afterwards
```
Models as in D7: `User.email` unique; `RefreshToken.tokenHash` unique, `expiresAt` TTL index, index on `familyId`.

**Rotation order** (it matters: the family must never look dead between two writes):
1. Find the token by hash. Missing or expired → `null`.
2. Insert the new token in the same family.
3. `findOneAndUpdate({ _id, revokedAt: null }, { revokedAt: now, replacedBy: newId })`. Matched → return the new token.
4. Not matched: re-read the old token. If `replacedBy` is set, `now - revokedAt < REFRESH_GRACE_MS`, and the family has another unrevoked token besides the new one → keep and return the new token.
5. Otherwise delete the new token and return `null`. If `replacedBy` was set (reuse, not logout), also revoke every unrevoked token in the family.

- [ ] **Step 1: Write failing tests**
  - Config: missing or 31-character `JWT_ACCESS_SECRET` names the variable; `15m` → 900 and `7d` → 604800; `15 minutes` is rejected; `COOKIE_SAMESITE=none` with `COOKIE_SECURE=false` is rejected.
  - Password: the hash starts with `$argon2id$`; right → true, wrong → false, `null` hash → false.
  - Access token: round-trips the user id; expired, wrong-secret, tampered and `alg: none` tokens → `null`.
  - Sessions (fixed `now` values passed in):
    - the stored document contains no raw token;
    - rotate returns a different token for the same user, and the new one rotates again;
    - reuse 11 s after rotation → `null`, and the newest token also stops working;
    - reuse 9 s after rotation → a working token, and the first replacement still works;
    - two `rotateSession(sameToken)` via `Promise.all` → both succeed and both results rotate again;
    - after `revokeSession`, both the current token and one rotated 1 s earlier → `null`;
    - an expired token → `null`; an unknown token → `null`.
- [ ] **Step 2:** `docker compose up -d`, then `pnpm --filter server exec vitest run test/config.test.ts test/password.test.ts test/accessToken.test.ts test/sessions.test.ts` → FAIL.
- [ ] **Step 3:** `pnpm --filter server add argon2 jose` and implement. In `.env.example` give `JWT_ACCESS_SECRET` a comment with `openssl rand -base64 48`, no value.
- [ ] **Step 4:** Same tests → PASS; `pnpm --filter server test` → all Phase 1 tests still pass.
- [ ] **Step 5:** Commit `feat(server): argon2 passwords, access tokens, rotating refresh sessions`.

---

### Task 3: Auth endpoints, CSRF guard, rate limits

**Files:**
- Create: `apps/server/src/auth/cookies.ts`, `http/api.ts`, `http/errors.ts`, `http/middleware/csrf.ts`, `http/middleware/requireAuth.ts`, `http/middleware/rateLimit.ts`, `http/routes/auth.ts`, `test/helpers/testApi.ts`
- Modify: `apps/server/src/http/app.ts`, `apps/server/src/index.ts`, `apps/server/src/auth/accessToken.ts`, `apps/server/vitest.config.ts`, `apps/server/package.json`
- Test: `apps/server/test/auth.api.test.ts`, `apps/server/test/rateLimit.test.ts`

**Interfaces:**
- Consumes: Task 1 schemas; Task 2 sessions, tokens, passwords.
- Produces:
```ts
createApi(deps: { config: Config; redis: Redis }): express.Router;
createApp(deps: { …existing; api?: express.Router });         // mounted at /api, before the 404 handler
class HttpError extends Error { constructor(status: number, code: ErrorCode, message: string, extra?: object) }
parseBody<T>(schema: z.ZodType<T>, req: Request): T;          // throws HttpError 400 naming the first bad field
requireAuth(config: Config): RequestHandler;                  // sets res.locals.userId, else 401 UNAUTHORIZED
userIdOf(res: Response): string;
authenticate(cookieHeader: string | undefined, config: Config): Promise<string | null>;  // accessToken.ts; Phase 3's /host handshake uses it
testApi(name: string): { agent(): TestAgent; config: Config }; // sends Origin, unique X-Forwarded-For per agent, TRUST_PROXY=1
```

Behaviour:
- `register` 201 and `login` 200 return `UserDto` and set both cookies. `refresh` 204. `logout` 204, even with no cookie. `me` 200.
- A duplicate email → 409 `EMAIL_TAKEN`, taken from the unique index error so simultaneous registrations are safe too.
- Unknown email and wrong password give the same 401 body: `Wrong email or password`.
- A failed refresh → 401 and clears both cookies. `me` for a deleted user → 401.
- JSON body limit 512 kB (50 full questions exceed Express's 100 kB default). Malformed JSON → 400, too large → 413, other content types → 415; all with code `BAD_REQUEST`, handled in `app.ts`'s error handler along with `HttpError`.
- Limiters use Redis with key prefix `rl:`, an in-memory `insuranceLimiter` and `rejectIfRedisNotReady`, so login still works while Redis is down. Over the limit → 429 `RATE_LIMITED` with `Retry-After`. A successful login clears that IP+email counter.

- [ ] **Step 1: Write failing tests** (Supertest, real Mongo and Redis)
  - Register sets `access` (`Path=/`) and `refresh` (`Path=/api/auth`), both `HttpOnly; SameSite=Lax`; with none/secure config, both have `Secure; SameSite=None`; neither has `Domain`.
  - Register → `me` returns the user with no `passwordHash`; without cookies → 401.
  - Duplicate email in different case → 409; two parallel registrations of one email → one 201 and one 409.
  - Login: wrong password and unknown email → identical 401 bodies.
  - Refresh rotates the cookie; logout then refresh with the old cookie → 401.
  - Origin `https://evil.test`, or none, on `POST /api/auth/login` → 403 `FORBIDDEN`; `GET /api/auth/me` with no Origin is unaffected.
  - `text/plain` body → 415; `{bad` → 400; 600 kB → 413.
  - The 6th login in a minute for one IP+email → 429 with `Retry-After`; a different email from that IP still gets 401. With an unreachable Redis client, login still answers and the 6th attempt is still 429.
- [ ] **Step 2:** `pnpm --filter server exec vitest run test/auth.api.test.ts test/rateLimit.test.ts` → FAIL.
- [ ] **Step 3:** `pnpm --filter server add rate-limiter-flexible cookie` and implement; wire `createApi({ config, redis: pub })` in `index.ts`.
- [ ] **Step 4:** Set the server `test` script to `vitest run --coverage` and add `thresholds: { lines: 70 }` to its coverage config (D16's gate; CI already runs `pnpm test`).
- [ ] **Step 5:** `pnpm --filter server test` → PASS, lines ≥ 70%.
- [ ] **Step 6:** Commit `feat(server): auth endpoints with csrf guard and rate limits`.

---

### Task 4: Quiz API

**Files:**
- Create: `apps/server/src/models/quiz.ts`, `apps/server/src/http/routes/quizzes.ts`
- Modify: `apps/server/src/http/api.ts`
- Test: `apps/server/test/quizzes.api.test.ts`

**Interfaces:**
- Consumes: `requireAuth`, `userIdOf`, `parseBody`, `HttpError`; `CreateQuizSchema`, `UpdateQuizSchema`, `publishProblems`.
- Produces: the seven `/api/quizzes` routes in PLAN.md §3.2. List → `QuizSummaryDto[]`, newest `updatedAt` first. Create 201, duplicate 201, delete 204; the rest 200. All but list and delete return `QuizDto`. `QuizModel` is used by Phase 3 to snapshot a quiz.

Schema as in D7 with index `{ ownerId: 1, updatedAt: -1 }`, `timestamps`, and `optimisticConcurrency: true`; a `VersionError` → 409 `CONFLICT`. The list query must not load question bodies (aggregate with `$size`). Duplicate appends ` (copy)`, shortening the original title so the result fits 120 characters.

- [ ] **Step 1: Write failing tests**
  - Create → draft with no questions; PATCH all three types → GET returns them deep-equal and in order.
  - PATCH `{title}` leaves the questions alone; an empty-text draft question saves; an unknown correct id → 400.
  - Publish an incomplete quiz → 422 `QUIZ_INCOMPLETE`, `problems` equals `publishProblems(quiz)`, status still `draft`. Complete → `published`.
  - PATCH a published quiz: still complete → stays `published`; correct answer removed → becomes `draft`.
  - Duplicate a published quiz → `draft`, title `X (copy)`, new id, original unchanged; a 120-character title still works.
  - As a second user: GET, PATCH, DELETE, duplicate and publish → 404, and the quiz is unchanged; it is absent from that user's list. Id `not-an-id` → 404. No cookies → 401.
  - List is newest first with correct `questionCount` and no `questions` key.
  - 50 questions with every text at its limit in 3-byte characters → 200.
- [ ] **Step 2:** `pnpm --filter server exec vitest run test/quizzes.api.test.ts` → FAIL.
- [ ] **Step 3:** Implement the model and router.
- [ ] **Step 4:** `pnpm --filter server test` → PASS, lines ≥ 70%.
- [ ] **Step 5:** Commit `feat(server): quiz CRUD, duplicate and publish`.

---

### Task 5: Web routing, API client, auth pages

**Files:**
- Create: `apps/web/src/api/baseQuery.ts`, `api/api.ts`, `components/RequireAuth.tsx`, `components/Field.tsx`, `components/Button.tsx`, `pages/LandingPage.tsx`, `pages/LoginPage.tsx`, `pages/RegisterPage.tsx`, `test/helpers/render.tsx`
- Modify: `apps/web/src/App.tsx`, `main.tsx`, `config.ts` (`apiUrl` from `VITE_API_URL`), `store/index.ts` (export `createStore()`), `pages/StatusPage.tsx`, `test/StatusPage.test.tsx`, `apps/web/package.json`
- Test: `apps/web/test/baseQuery.test.ts`, `apps/web/test/auth.test.tsx`

**Interfaces — Produces:**
```ts
baseQueryWithRefresh   // credentials: 'include'
api = createApi({ tagTypes: ['Me', 'Quiz', 'Game'], … })
// endpoints: getMe (UserDto | null; null = logged out), register, login, logout
errorMessage(error: unknown): string;     // server message, or "Can't reach the server. Check your connection."
<RequireAuth />                           // layout route; <Outlet/> when logged in
renderApp(path: string, handlers): { store, user }   // test helper: MemoryRouter + stubbed fetch
```
- On 401 from anything except `login`, `register` and `refresh`: one shared in-flight refresh promise, then retry the request once. If the refresh itself gets 401 → set `getMe` to `null`. If it fails any other way (network, 5xx) → return that error and keep the session.
- `RequireAuth`: loading skeleton → `null`: redirect to `/login?next=<path>` → error: message and Retry button → otherwise the page. `next` is only followed when it starts with a single `/`; otherwise `/dashboard`.
- After login or register: reset cached data, then refetch `getMe`. If it returns `null`, stay on the page and show: `Your browser blocked the sign-in cookie. Use Chrome or Firefox in a normal window.`
- Logout resets the cache and goes to `/`.
- The play socket now connects when `StatusPage` mounts, not in `main.tsx`, so hosts editing quizzes hold no socket.

- [ ] **Step 1: Write failing tests**
  - baseQuery: three parallel 401s → exactly one refresh call, and all three succeed; refresh 401 → `getMe` data is `null`; refresh network failure → an error, and `getMe` data is unchanged; a 401 from login → no refresh call.
  - auth: `/dashboard` logged out → login page, and after login → back to `/dashboard`; `next=//evil.test` → `/dashboard`; a wrong password shows the server's message; login 200 followed by `me` 401 → the blocked-cookie message; API unreachable → Retry button and not the login page; `EMAIL_TAKEN` shows on the email field.
- [ ] **Step 2:** `pnpm --filter web test` → FAIL.
- [ ] **Step 3:** `pnpm --filter web add react-router`, `pnpm --filter web add -D @testing-library/user-event`, and implement. Labels are real `<label>`s, field errors use `aria-describedby`, and password fields use the correct `autocomplete` values.
- [ ] **Step 4:** `pnpm --filter web test && pnpm --filter web build` → PASS.
- [ ] **Step 5:** Commit `feat(web): routing, api client with refresh, auth pages`.

---

### Task 6: Dashboard and new-quiz page

**Files:**
- Create: `apps/web/src/pages/DashboardPage.tsx`, `apps/web/src/pages/NewQuizPage.tsx`, `apps/web/src/editor/QuizMetaForm.tsx`
- Modify: `apps/web/src/api/api.ts`, `apps/web/src/App.tsx`
- Test: `apps/web/test/dashboard.test.tsx`

**Interfaces:**
- Produces endpoints `listQuizzes, getQuiz(id), createQuiz(body), updateQuiz({id, body}), deleteQuiz(id), duplicateQuiz(id), publishQuiz(id)`. `updateQuiz` patches the `getQuiz` cache optimistically and undoes it on failure; its response sets only `status` and `updatedAt` there, so newer local content survives.
- `QuizMetaForm({ value: { title, description }, onChange })`, reused by the editor.

- [ ] **Step 1: Write failing tests:** the list shows title (`Untitled quiz` when empty), status and question count; the empty state links to `/quizzes/new`; delete asks for confirmation and only then sends the request; duplicate shows the copy; `/quizzes/new` creates and lands on `/quizzes/<id>/edit`; double-clicking Create sends one request.
- [ ] **Step 2:** `pnpm --filter web exec vitest run test/dashboard.test.tsx` → FAIL.
- [ ] **Step 3:** Implement. Creation runs on submit, never in an effect (StrictMode would create two).
- [ ] **Step 4:** `pnpm --filter web test` → PASS.
- [ ] **Step 5:** Commit `feat(web): dashboard and quiz creation`.

---

### Task 7: Editor state and autosave logic

**Files:**
- Create: `apps/web/src/editor/editorReducer.ts`, `apps/web/src/editor/useAutosave.ts`
- Test: `apps/web/test/editorReducer.test.ts`, `apps/web/test/useAutosave.test.tsx`

**Interfaces — Produces:**
```ts
type Draft = { title: string; description: string; questions: Question[] };
type EditorState = { draft: Draft; selectedId: string | null; revision: number };   // revision +1 per content change
type EditorAction =
  | { type: 'metaChanged'; patch: Partial<Pick<Draft, 'title' | 'description'>> }
  | { type: 'questionAdded'; questionType: QuestionType }
  | { type: 'questionChanged'; id: string; patch: Partial<Pick<Question, 'text' | 'timeLimitSec' | 'points'>> }
  | { type: 'typeChanged'; id: string; questionType: QuestionType }
  | { type: 'optionAdded' | 'questionDuplicated' | 'questionDeleted' | 'selected'; id: string }
  | { type: 'optionChanged'; id: string; optionId: string; text: string }
  | { type: 'optionDeleted' | 'correctToggled'; id: string; optionId: string }
  | { type: 'questionMoved'; id: string; by: -1 | 1 };
initEditor(quiz: QuizDto): EditorState;
editorReducer(state: EditorState, action: EditorAction): EditorState;
type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';
useAutosave(opts: { draft: Draft; revision: number; save: (draft: Draft) => Promise<void>; delayMs?: number }):
  { status: SaveStatus; flush: () => Promise<boolean> };    // default 3000 ms; flush → true when everything is saved
```
Reducer rules: new questions default to 20 s and 1000 points; `tf` gets options True and False; `multi`→`single` keeps only the first correct id; switching to `tf` replaces the options and clears the answer; deleting an option also removes it from the correct ids; duplicates get new question and option ids, with the correct ids remapped; deleting selects a neighbour; limits (50 questions, 2–4 options) and moves past either end are no-ops that keep `revision`.

Autosave rules: one save at a time; edits made during a save trigger another afterwards; a failed save keeps the draft dirty and retries on the next edit or flush; unmounting while dirty saves immediately; `beforeunload` warns while not saved.

- [ ] **Step 1: Write failing tests:** one per reducer rule, plus a check that every action sequence in the test yields questions accepted by `QuestionSchema`. For the hook, with fake timers: no save at 2999 ms and one at 3000 ms; typing restarts the delay; an edit during a slow save leads to a second save with the newest draft and `status` never becomes `saved` in between; `flush` during a save waits and then sends the newer draft; rejection → `error`, and `flush` retries; unmount while dirty saves once; unmount when saved sends nothing.
- [ ] **Step 2:** `pnpm --filter web exec vitest run test/editorReducer.test.ts test/useAutosave.test.tsx` → FAIL.
- [ ] **Step 3:** Implement both. Ids come from RTK's `nanoid`.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(web): quiz editor reducer and autosave`.

---

### Task 8: Editor page

**Files:**
- Create: `apps/web/src/pages/EditorPage.tsx`, `apps/web/src/editor/QuestionList.tsx`, `editor/QuestionEditorCard.tsx`, `editor/PublishBar.tsx`
- Modify: `apps/web/src/App.tsx` (`/quizzes/:id/edit`)
- Test: `apps/web/test/EditorPage.test.tsx`

**Interfaces — Consumes:** Task 6 endpoints and `QuizMetaForm`; Task 7 reducer and hook; `publishProblems`, `TIME_LIMITS_SEC`, `POINTS`.

Layout per PLAN.md §4.3: question list with up/down on the left, edit panel on the right, stacked on narrow screens. `Alt+↑/↓` moves the selected question; `Ctrl/Cmd+S` saves and suppresses the browser dialog. A `role="status"` line shows Saved / Unsaved changes / Saving… / Couldn't save. Correct answers are radios for `single` and `tf`, checkboxes for `multi`. Publish flushes, checks `publishProblems`, then calls the API; each listed problem is a button that selects its question. When a save moves the quiz to draft, show `Moved back to draft: finish the questions, then publish again.` An unknown quiz id shows "Quiz not found" with a link to the dashboard.

- [ ] **Step 1: Write failing tests:** build one question of each type through the UI, press `Ctrl+S`, and check the PATCH body against `UpdateQuizSchema` and the expected answers; `Alt+↓` reorders; publishing an incomplete quiz lists the problems without calling publish, and clicking one selects that question; publishing a complete quiz with unsaved edits sends PATCH before publish; if that save fails, publish is not called; a published quiz made incomplete shows the draft notice; edit, leave straight away, reopen → the edit is visible and was sent once; a 404 shows "Quiz not found".
- [ ] **Step 2:** `pnpm --filter web exec vitest run test/EditorPage.test.tsx` → FAIL.
- [ ] **Step 3:** Implement. Split `EditorPage` into a loader and an inner `Editor` keyed by quiz id, so the reducer initialises once from loaded data.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm format:check && pnpm build` → all exit 0.
- [ ] **Step 5:** Commit `feat(web): quiz editor`.

---

### Task 9: Production image, real-browser check, docs

**Files:**
- Modify: `DEPLOYMENT.md`, `PLAN.md`; `Dockerfile` only if Step 1 fails

- [ ] **Step 1: Image.** Build it, then run argon2 inside:
  `docker build -t quizarena-server:p2 . && docker run --rm quizarena-server:p2 node -e "require('argon2').hash('x').then(h=>console.log(h.slice(0,9)))"` → `$argon2id`.
  `docker run --rm quizarena-server:p2 ls node_modules/argon2/prebuilds` → includes `linux-arm64` (EC2's architecture).
  `docker image inspect -f '{{.Size}}' quizarena-server:p2` → ≤ 270 MB.
- [ ] **Step 2: Interim setup in real browsers.** Behind a local Caddy with its internal CA, serve the web build at `https://app.localtest.me:8443` and two server replicas at `https://127-0-0-1.sslip.io:8443`, using `COOKIE_SAMESITE=none` and `COOKIE_SECURE=true`. Both names resolve to 127.0.0.1 but are different sites, like production. Playwright scripts stay in the scratchpad (the committed e2e suite is Phase 5).
  In Chromium and Firefox: register → build a 5-question quiz with all three types → publish → reload → still logged in; delete the `access` cookie → reload → still logged in; open two tabs, delete `access`, reload both together → both logged in.
  Expected: every check passes in both browsers. Look at screenshots of each page at 1280 px and 390 px.
- [ ] **Step 3: DEPLOYMENT.md.**
  - §7.3 and §8.3: the connection check is now at `/status`.
  - §8.3 step 4: cookies show SameSite `None` in the interim and `Lax` after the domain switch; the Safari check is only for after the switch.
  - §9.1: before this deploy, check that `.env` has `JWT_ACCESS_SECRET` (≥ 32 characters), `COOKIE_SECURE=true` and `COOKIE_SAMESITE=none`; the server now refuses to start without a valid secret, and `deploy.sh` then restores the old tag.
  - §12 (6): add the blocked-cookie message, and correct the claim that login never works from a `vercel.app` URL (the production one works in the interim).
- [ ] **Step 4: PLAN.md.** Record approved decisions 1–6 in D7, D9, §3.2, §3.3 and §4.1, and tick Phase 2's [CLAUDE] items.
- [ ] **Step 5:** `pnpm format:check` → exit 0. Commit `docs: phase 2 deployment steps and approved amendments`.

---

### After Task 9

- [ ] One whole-branch review by a fresh reviewer on the most capable model; fix what it finds, with a test for each bug.
- [ ] Report: what was built, test and coverage results, deviations, manual deploy steps.
- [ ] **[ME]** Merge, push, deploy with DEPLOYMENT.md §9.1. Resend sign-up (§6b) is not needed until Phase 4.

**Phase 2 acceptance (PLAN.md §5):** register → create a 5-question quiz with all three types → publish → reload → still logged in, in Chrome and Firefox (Safari/iPhone after the domain switch); server tests ≥ 70%.
