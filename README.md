# QuizArena

## ▶ Watch it in 23 seconds

<!-- ⬇ DROP brag.mp4 ON THE NEXT LINE ⬇ -->

_QuizArena runs live quizzes for a classroom or a party: the question is on the big screen, and
everyone answers on their phone with nothing to install. Sound on._

| Time | What you're seeing                                                    |
| ---- | --------------------------------------------------------------------- |
| 0:00 | A question fills the big screen, with 6 seconds left to answer        |
| 0:02 | The big screen and two phones: both players pick an answer            |
| 0:06 | Time's up: the right answer, the points on each phone, then the top 5 |
| 0:10 | The last question: what do players need to install? Nothing           |
| 0:14 | The load test with 500 simulated players: 5,000 answers, 0 lost       |
| 0:17 | The podium: third, second, first                                      |
| 0:19 | The name and the address                                              |

Live quizzes for a classroom or a party: the question is on the big screen, everyone answers on
their phone, and the scores move after every question.

**Live:** [quizarena.minhajps.dev](https://quizarena.minhajps.dev)

> ⟨fill in: demo GIF, `docs/images/demo.gif` — see [How to record it](#recording-the-demo-gif)⟩

## What it does

| Host: write a quiz                     | Big screen: question and answers                          | Players: answer on the phone                            |
| -------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------- |
| ![Quiz editor](docs/images/editor.png) | ![A question on the projector](docs/images/projector.png) | ![The same question on a phone](docs/images/player.png) |

- **Hosts** write quizzes (single answer, multiple answers, true or false), run the game from a
  control page, and get results per player and per question, as a page, a CSV file and an email.
- **The projector page** shows the code and a QR code, the question, the answers and the podium.
- **Players** need no account: code, nickname, play. A reloaded phone or a lost connection comes
  back to the same seat with the same score.

## Architecture

```mermaid
flowchart LR
  subgraph Users
    P[Players' phones]
    H[Host: control page]
    PJ[Projector page]
  end

  subgraph Vercel
    WEB["quizarena.minhajps.dev<br/>React app (static)"]
  end

  subgraph EC2["EC2 t4g.small · Mumbai · Docker Compose"]
    CADDY["Caddy<br/>HTTPS + load balancer"]
    S1["server-1<br/>Express · Socket.io · BullMQ"]
    S2["server-2<br/>Express · Socket.io · BullMQ"]
    R[("Redis<br/>running games · leaderboards<br/>pub/sub · job queues")]
  end

  ATLAS[("MongoDB Atlas<br/>users · quizzes · results")]
  RESEND["Resend<br/>email"]
  GH["GitHub Actions<br/>test · build arm64"]
  ECR[("Amazon ECR")]

  P & H & PJ -->|HTTPS| WEB
  P & H & PJ -->|"HTTPS / WSS<br/>quizarena-api.minhajps.dev"| CADDY
  CADDY --> S1 & S2
  S1 & S2 <--> R
  S1 & S2 -->|"quizzes, results"| ATLAS
  S1 & S2 -->|"report"| RESEND
  GH -->|"push, OIDC role"| ECR
  EC2 -.->|"pull, instance role"| ECR
```

A running game lives only in **Redis**, so either replica can serve any player and one of them can
die in the middle of a question. The **Socket.io Redis adapter** carries messages between the
replicas. **BullMQ** ends questions on time, saves finished games and sends reports. **MongoDB**
holds what has to last: users, quizzes, results. **Caddy** gets the certificates and sends every
new connection to the replica with the fewest.

## Engineering highlights

- **One clock decides.** Every answer is timed with the clock of Redis, inside the Lua script that
  stores it. An answer 1 ms after the end is refused, whichever replica it reached and whatever the
  phone's clock says.
- **Repeating a request is harmless.** Phones on bad Wi-Fi send again. The script stores the first
  answer of a player and returns the same result for every repeat, so nothing counts twice.
- **Timers survive a crash.** The end of a question is a delayed BullMQ job in Redis, not a
  `setTimeout`. If the replica that started the question dies, the other one ends it. A test kills
  one in the middle of a question on every CI run.
- **WebSocket only.** Without the polling fallback, a connection is one TCP stream that stays on one
  replica by nature, so the load balancer needs no sticky sessions.
- **Logins that notice theft.** Access tokens live 15 minutes. Refresh tokens change at every use,
  and using an old one ends all sessions of that login. Both are `httpOnly` cookies.
- **Contracts are shared code.** The same zod schemas check messages on the server and give the
  browser its types. The scoring formula exists in TypeScript and in Lua; a test compares them.

## Measured results

One game, 10 questions of 10 seconds. Each player answers after a random 1 to 8 seconds. Every
percentile comes from the raw samples. How it works: [loadtest/README.md](loadtest/README.md).

### 500 players in one game

| Metric                     | Definition                                                               | Local                    | Production                    |
| -------------------------- | ------------------------------------------------------------------------ | ------------------------ | ----------------------------- |
| Players                    | joined / requested; reached the end                                      | 500 / 500; 500           | 500 / 500; 500                |
| Answer ack p50 / p95 / p99 | answer sent → acknowledgement received, 5,000 answers                    | 1.133 / 1.964 / 2.196 ms | 43.488 / 120.484 / 189.479 ms |
| Reveal fan-out p95         | server time of the reveal → leaderboard received, clocks matched         | 32 ms                    | 253.5 ms                      |
| Question broadcast skew    | first → last player to receive the same question, median / maximum of 10 | 13 / 18 ms               | 27 / 140 ms                   |
| Refused answers            | answers in time that did not count                                       | 0 of 5,000               | 0 of 5,000                    |
| Late answers               | sent 50 ms after the end on purpose; all have to be refused              | 10 of 10 refused         | 10 of 10 refused              |
| Disconnects                | connections lost during the game                                         | 0                        | 0                             |
| Peak CPU, each replica     | 100% = one core                                                          | 34.3% and 39.4%          | 61.8% and 56.0%               |
| Peak CPU, Caddy            | all traffic passes through it; 100% = one core                           | 64.3%                    | 84.5%                         |
| Peak memory, each replica  | limit 450 MiB                                                            | 143.4 and 116.3 MiB      | 113.6 and 149.0 MiB           |

**The local numbers show that the software holds up, not how fast it is over the internet.** Players,
servers and databases shared one laptop, so there was no network in between.

| Setup          | Local                                                                   | Production                                    |
| -------------- | ----------------------------------------------------------------------- | --------------------------------------------- |
| Date, commit   | 2026-12-29, server code of `abf0562`                                    | 2026-12-29, `9a110bc`                         |
| Server         | AMD Ryzen 5 5600H laptop (12 threads, 16 GB), x86-64                    | AWS t4g.small, 2 vCPU Graviton2, 2 GB, Mumbai |
| Containers     | 2 replicas (450 MiB each), Redis and Caddy with the production settings | the same                                      |
| MongoDB        | container on the same laptop                                            | Atlas free cluster, Mumbai                    |
| Players run on | the same laptop                                                         | a laptop in Pala, Kerala, on Wi-Fi            |
| CPU credits    | –                                                                       | 576 before, 576 after (the maximum)           |

Raw data, production: [summary](docs/load-test/2026-12-29-prod-500.summary.json),
[Artillery report](docs/load-test/2026-12-29-prod-500.artillery.json),
[CPU and memory](docs/load-test/2026-12-29-prod-500.stats.txt).
Local: [summary](docs/load-test/2026-12-29-local-500.summary.json),
[Artillery report](docs/load-test/2026-12-29-local-500.artillery.json),
[CPU and memory](docs/load-test/2026-12-29-local-500.stats.txt).

### A replica restarts in the middle of a question

100 players, 10 questions. `server-1` was restarted while question 3 was being answered. Afterwards a
script compared every stored answer and score with what the phones had seen.

|                                                                     | Local                               | Production                                  |
| ------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------- |
| Players who reached the end                                         | 100 of 100                          | 100 of 100                                  |
| Connections lost and restored                                       | 50, with 11 answers on the way      | 50, with 14 answers on the way              |
| Answer ack p50 / p95 / p99 / maximum, waiting included              | 1.377 / 2.203 / 51.988 / 861.412 ms | 75.277 / 450.583 / 1,263.094 / 3,479.331 ms |
| Accepted answers that are missing                                   | 0 of 1,000                          | 0 of 1,000                                  |
| Scores that differ between phone, stored answers, Redis and MongoDB | 0                                   | 0                                           |
| Answers stored after the end of their question                      | 0                                   | 0                                           |

Raw data, production: [summary](docs/load-test/2026-12-29-prod-100-restart.summary.json),
[Artillery report](docs/load-test/2026-12-29-prod-100-restart.artillery.json).
Local: [summary](docs/load-test/2026-12-29-local-100-restart.summary.json),
[Artillery report](docs/load-test/2026-12-29-local-100-restart.artillery.json),
[CPU and memory](docs/load-test/2026-12-29-local-100-restart.stats.txt).

Locally the restart explains the slowest answers: those 11 waited for a new connection. In production
the 14 interrupted answers took between 101 and 1,762 ms, but that is not the whole story: the slowest
answer of all, 3,479 ms, belongs to question 1, before the restart, and so do most of the slow ones.
The cause was not measured, but AWS did not throttle the server: its CPU credits stayed at the maximum
of 576. This run shows that nothing is lost; for speed, see the 500-player run.

### Test coverage and use

- Server code: **98.22% of lines** (1,106 of 1,126), 88.9% of branches. CI fails below 70%, and below
  95% for the game engine.
- Played by ⟨fill in: number⟩ people in a live session on ⟨fill in: date⟩.

## Tech stack

**Web:** React 19 · Redux Toolkit + RTK Query · Tailwind CSS 4 · Motion · Vite 8
**Server:** Node.js 24 · Express 5 · Socket.io 4 · BullMQ · Redis 8 (Lua) · MongoDB 8 + Mongoose · zod
**Infrastructure:** Docker Compose · Caddy · AWS EC2 (Graviton) + ECR · Vercel · GitHub Actions
**Tests:** Vitest · Supertest · Playwright + axe · Artillery
TypeScript everywhere, in one pnpm workspace.

## Run it locally

You need Linux (or macOS), Docker with Compose, Node.js 24 and pnpm 10. On Fedora:
[DEPLOYMENT.md §0](DEPLOYMENT.md#laptop-tools-fedora-44) has the commands.

```bash
git clone https://github.com/Minhaj225/quizArena.git
cd quizArena
pnpm install
docker compose up -d --wait                 # Redis and MongoDB
cp apps/server/.env.example apps/server/.env
sed -i "s|^JWT_ACCESS_SECRET=.*|JWT_ACCESS_SECRET=$(openssl rand -base64 48)|" apps/server/.env
pnpm dev
```

Open <http://localhost:5173>. Emails are only logged as long as `RESEND_API_KEY` is empty.

## Tests

```bash
export REDIS_URL=redis://localhost:6379 MONGODB_URI=mongodb://localhost:27017/quizarena-test
pnpm test                                             # unit and integration, needs the containers
pnpm --filter e2e exec playwright install chromium    # once
pnpm --filter e2e e2e                                 # a full game in Chromium; stop `pnpm dev` first
```

- **Unit and integration:** real Redis and MongoDB, no mocks of either. Two servers share one Redis
  in the socket tests: a full game across both, late and repeated answers, rejoining, and a replica
  that is killed in the middle of a question.
- **End to end:** a host, a projector and two phones play a quiz from sign-up to the CSV file.
  [axe](https://github.com/dequelabs/axe-core) checks each view on the way with its WCAG 2.1 A and AA
  rules.
- **Load:** see [loadtest/README.md](loadtest/README.md).

CI runs the first two on every pull request.

## Deployment

One EC2 instance (t4g.small, 2 vCPU, 2 GB) runs two replicas, Redis and Caddy with Docker Compose.
A push to `main` builds an arm64 image and pushes it to ECR; GitHub logs in with a short-lived OIDC
role, so no AWS key is stored anywhere. Deploying is a script on the server that restarts one replica
at a time and puts the old version back if the new one does not become healthy.

[DEPLOYMENT.md](DEPLOYMENT.md) has every step, from an empty AWS account to troubleshooting.

## Decisions

[PLAN.md §2](PLAN.md#2-design-decisions) lists the options, trade-offs and choices behind 22 design
decisions, with what changed during the build.

## Limitations, and what I'd do next

- **One machine.** If the EC2 instance or its Redis goes down, everything does. Next: Redis on
  ElastiCache with a replica, and the servers in two availability zones behind a load balancer.
- **MongoDB down at the end of a game:** nothing is lost, the game waits in Redis for up to 7 days.
  But reloading the results page meanwhile shows an error instead of "Saving results…".
- **Both replicas down:** the pages say that they are reconnecting, but a results page that failed
  to load has to be tried again by hand.
- **Networks that block WebSockets** cannot play. There is no polling fallback, on purpose.
- **Not built:** images in questions, a practice mode, teams.

## Recording the demo GIF

60 seconds, recorded with OBS (`sudo dnf install obs-studio`) and converted with `ffmpeg`.

| Seconds | What to show                                                                  |
| ------- | ----------------------------------------------------------------------------- |
| 0–8     | Create a quiz with three questions (sped up)                                  |
| 8–15    | Start hosting; the projector shows the code and the QR code                   |
| 15–25   | Three phones join, next to each other (three narrow browser windows work too) |
| 25–40   | A question, the answers, the reveal with its bars                             |
| 40–48   | In a terminal: restart `server-1`. The players reconnect and the game goes on |
| 48–55   | The podium                                                                    |
| 55–60   | The results page, the CSV file, the email                                     |

For the restart, use the production stack on your own computer, not the live site:

```bash
(cd loadtest && ./local.sh up)
VITE_API_URL=http://localhost:8080 VITE_SOCKET_URL=http://localhost:8080 pnpm --filter web dev
# the restart, in the terminal that is in the picture:
cd loadtest && ./local.sh restart server-1
```

Emails are off there: take the last scene from the live site, or leave the email out. OBS saves to
`~/Videos`; this makes a GIF of 800 pixels width at 10 frames per second:

```bash
ffmpeg -i ~/Videos/demo.mkv -vf "fps=10,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer" docs/images/demo.gif
ls -lh docs/images/demo.gif      # must stay below 10 MB, or GitHub does not show it
```

If it is too large, use `fps=8` and `scale=640:-1`. Then replace the line at the top of this file with
`![Demo](docs/images/demo.gif)`.
