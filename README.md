# ParikshaHub

ParikshaHub is the exam platform for a fictional recruitment board. The board has 9 lakh applicants, 450 centres, 3 shifts and paper OMR answer sheets. This repository is the Algohire full-stack take-home, built to the **minimum level**. It has:

- six services and four kinds of worker, which talk only through events and queues;
- a scenario runner that injects faults and checks the invariants;
- a plain web page for candidates and operators.

Read [docs/solution.md](docs/solution.md) first. It covers what was built, why, and what is not built yet.

## Run it

You need Docker with Compose v2 and nothing else. From a fresh clone:

```bash
docker compose up -d --build
```

This command starts Postgres, Redis, the S3 store (SeaweedFS), all six services and their workers, the two simulators and the web edge.

A one-shot `seed` container then loads a demo exam:

- 5 000 applicants, allocated to centres;
- an admit card for every applicant;
- scanned answer sheets;
- a provisional answer key and a revised one.

The seed takes a few minutes. To follow it, run `docker compose logs -f seed`; it ends with `demo seed: seeded`. If the exam is already seeded, the seed does nothing.

Open **http://localhost:8080** and sign in:

| Who | Username | Password |
| --- | --- | --- |
| Demo candidate | `A0000001` | `2000-01-01` (date of birth) |
| Operations | `ops` | `ops-demo` |
| Board admin | `admin` | `admin-demo` |
| Scanning hubs | `hub01`, `hub02` | `hub-demo` |
| Department | `dept01` | `dept-demo` |

What each sign-in shows:

- **New candidate:** on the sign-in page, **Apply for the exam** takes a name, date of birth, three district choices and any ground-floor or scribe need, and returns an application number. Sign in with it and the date of birth, then **Pay application fee**: the gateway simulator confirms the payment in a few seconds. The candidate gets a centre at the next allocation run (started by ops).
- **Candidate:** fee status, exam centre and seat, admit card PDF, and marks under each answer-key version, with a per-question explanation of why the marks changed.
- **Ops:** allocation runs, admit-card progress and marks recomputes. The page refreshes every 5 s.

All credentials are local demo values. The JWT, HMAC and QR signing keys are generated into a Docker volume at first start and are never committed.

To stop the stack, run `docker compose down`. To stop it and wipe all data, run `docker compose down -v`.

## Tests and scenarios

All of these commands run inside containers:

```bash
# Every unit and integration suite, then the end-to-end suite against the running stack.
# The end-to-end suite runs scenarios 1, 4, 2, 7 and 10 at test scale, then checks the demo UI.
docker compose run --rm runner test

# One scenario, seedable, with its invariant checks. Prints a pass/fail table and exits non-zero on failure.
docker compose run --rm runner scenario 1 --seed 7
docker compose run --rm runner scenario 2 --seed 1 --scale 20000
docker compose run --rm runner scenario all --seed 1    # default scales: scenario 2 allocates 9 lakh (about 27 min)
```

| Scenario | What it does | Default scale |
| --- | --- | --- |
| 1 | Payment times out, then the success callback arrives twice, once an hour late | 1 applicant |
| 2 | Allocates all applicants to centre seats, with no overfill, accessibility needs met and an identical re-run | 900 000 |
| 4 | Generates admit cards, with the worker killed halfway | 20 000 |
| 7 | A hub upload breaks halfway and resumes; another hub uploads the same batch twice | 2 000 sheets |
| 10 | A revised key changes 3 answers and drops 1 question; marks are rescored, renormalised and explained | 3 000 sheets |

Integration tests use their own database (`ph_test`) and Redis DB 1, so running them never touches the demo data.

## Scaling and killing workers

```bash
docker compose up -d --scale admitcard-worker=4     # 75 cards/s with 1 worker, 148 cards/s with 4 (measured)
docker compose kill admitcard-worker                # jobs return to the queue; restart: unless-stopped brings it back
docker compose logs -f admitcard-worker
```

Each worker kind is its own Compose service:

- `allocation-worker`
- `admitcard-worker`
- `ingest-worker`
- `scoring-worker`

You can scale or kill each one independently. The scenario runner can also kill a worker in the middle of a job through a fault switch, so it does not need the Docker socket.

## Repository layout

```
packages/shared        event envelope, outbox/relay/consumer, queues, auth, clock, HTTP helpers
packages/sheet-codec   simulated OMR sheet image encode/decode
services/              registration, payments, allocation, admit-cards, scanning, scoring
simulators/            gateway-sim (payment gateway), hub-sim (scanning hub)
runner/                scenario runner, invariant checks, demo seed, end-to-end tests
web/                   React + Vite status page, served by the nginx edge
docker/                Dockerfiles, nginx config, Postgres roles, secrets init
```

## Documentation

- [docs/solution.md](docs/solution.md): requirements, conflicts and decisions, architecture, decision records, scenario table, limitations, AI usage
- [docs/events.md](docs/events.md): every event and queue
- [docs/openapi.yaml](docs/openapi.yaml): every HTTP route, with roles
- [docs/operations.md](docs/operations.md): measured numbers, what breaks first, monitoring, cost
- [Design spec](docs/superpowers/specs/2026-12-05-parikshahub-minimum-design.md) and [implementation plan](docs/superpowers/plans/2026-12-05-parikshahub-minimum.md)

Walkthrough video: [ParikshaHub walkthrough (Google Drive)](https://drive.google.com/file/d/1025j7Sj31CyUh1M2mobaL9nMA2u3jRhg/view?usp=drive_link).
