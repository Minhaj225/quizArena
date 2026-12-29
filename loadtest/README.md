# Load test

Plays a real game: one scripted host, up to 500 scripted players, 10 questions. It uses the same
REST and WebSocket messages as the web app. Afterwards `verify` compares what every player saw with
what the server stored.

## What it measures

| Metric                  | Definition                                                                                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Answer ack p50/p95/p99  | `answer:submit` sent → acknowledgement received. Accepted answers only; a repeated answer counts from its first attempt.                      |
| Reveal fan-out p95      | Server time of the reveal → `leaderboard:update` received. The clocks are matched as in the app: the best of 5 `time:sync` rounds per player. |
| Question broadcast skew | First → last player to receive the same question. Median and maximum over the questions. All players share one clock, so this one is exact.   |

Percentiles come from the raw samples (nearest rank), so each is a value that was measured.
Artillery's own report rounds into buckets and is kept only as an attachment.

Players join at 20 per second. Each answers a random option 1 to 8 seconds after a question starts;
questions last 10 seconds. One more player, the "latecomer", answers every question 50 ms **after**
its end. All of those answers must be refused, and they are counted separately.

## Run it on this computer

You need Docker, and `pnpm install` in the root of the repo.

```bash
cd loadtest
ulimit -n 8192            # every player is a socket
./local.sh up             # two production containers behind Caddy, on http://127.0.0.1:8080
pnpm run game:500         # about 3½ minutes; Artillery is downloaded the first time
pnpm run verify -- --game <game id>
./local.sh down           # deletes the containers, their data and the secrets
```

`local.sh` starts `infra/docker-compose.prod.yml` as it is, with the memory limits, the Caddyfile
and the Redis settings of production. Different are only: plain HTTP on one port, MongoDB in a
container instead of Atlas, and an image built for this computer.

Peak CPU and memory of the containers, in a second terminal (Ctrl+C prints them):

```bash
pnpm run stats
```

### A replica dies in the middle of the game

```bash
pnpm run game:100
./local.sh restart server-1      # second terminal, 5 seconds after the first prints "question 3 shown"
pnpm run verify -- --game <game id>
```

## Run it against production

DEPLOYMENT.md §11 has the whole procedure, with the token on the server and the clean-up.

| Variable                      | Value                                                                       |
| ----------------------------- | --------------------------------------------------------------------------- |
| `TARGET`                      | Address of the API. Default: `http://127.0.0.1:8080`                        |
| `ORIGIN`                      | Address of the web app. The API accepts writes only from there              |
| `BYPASS_TOKEN`                | `RATE_LIMIT_BYPASS_TOKEN` of the server; lifts only the limit on joins      |
| `HOST_EMAIL`, `HOST_PASSWORD` | A host account that exists. Its game appears among the games of the account |

For `TARGET` on this computer all of them have defaults. `verify` and `stats` read from the server
over ssh: add `--ssh quizarena`, the name of the host in `~/.ssh/config`.

## Results

`results/` is not in git. Every run writes four files, `<date>T<time>-<local|prod>-<players>`:

- `.summary.json`: the numbers above.
- `.recording.json`: what every player saw. `verify` reads it.
- `.artillery.json`, `.artillery.log`: from Artillery.

`pnpm run stats` writes `<date>T<time>-<local|prod>.stats.txt`. Runs that are quoted in the main README are kept in [`docs/load-test/`](../docs/load-test/).

Exit code 1 means that the numbers must not be used: a player did not get in or did not reach the
end, a question or an answer was lost, or a late answer was accepted. The lines starting with
`PROBLEM` say which. That is about players whose connection held. Players who lost it can miss
questions, which is nobody's fault but leaves gaps in the numbers: lines starting with `NOTE` say how
many answers and leaderboards are missing.

## Good to know

- `verify` works until one hour after the game. Then Redis lets go of it.
- Ctrl+C ends the game on the server too.
- Other sizes: `pnpm run game --players 50 --questions 3`.
- "Load generator lag p99" is how late this computer itself was. If it is more than a few
  milliseconds, the computer was too busy and the latencies are too high.
- Artillery is not in `package.json`. It would add 400 MB to every install, so `run.ts` starts a
  fixed version of it with `pnpm dlx`.
