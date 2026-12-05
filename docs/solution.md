# ParikshaHub: solution

This document covers the minimum level of the Algohire full-stack take-home:

- the requirements we derived from the brief;
- the places where the brief conflicts with itself, and what we decided;
- how the system is built and why;
- which scenarios pass, and what is not built yet.

Related documents:

- [README](../README.md): how to run it
- [events.md](events.md): the event and queue catalogue
- [openapi.yaml](openapi.yaml): the HTTP routes
- [operations.md](operations.md): measured numbers and running it
- [the design spec](superpowers/specs/2026-12-05-parikshahub-minimum-design.md) and [the implementation plan](superpowers/plans/2026-12-05-parikshahub-minimum.md)

## 1. Derived requirements, by stakeholder

| Stakeholder | What they need | Where it lives |
| --- | --- | --- |
| **Applicant / candidate** | Register once and pay the fee at most once, even when the gateway times out or calls back twice. Get a seat in a preferred district, with accessibility needs (ground floor, scribe) always met. Download an admit card. See their marks under each answer key and why they changed. | `registration`, `payments`, `allocation`, `admit-cards`, `scoring`; web page |
| **Board (admin)** | Publish answer keys as versions, with exactly one final key. Never publish a result before every sheet is scored against the final key. Explain every mark from its key, score and sheet image. | `scoring` (key-sets, recompute runs, history) |
| **Operations** | Re-runnable allocations with identical output. Bulk runs (cards, rescoring) that survive killed workers without gaps or duplicates. A clock they can move. Fault switches. One correlation ID across request, job and event. Visible run status. | `allocation`, `admit-cards`, `scoring`, `@ph/shared`; ops page |
| **Scanning hubs** | Upload a batch that resumes after a break. Uploading the same batch twice, or from two hubs, must not double anything. A sheet whose bytes differ must be flagged, not silently replaced. | `scanning`, `hub-sim` |
| **Payment gateway** | Signed callbacks, and status queries that the platform can trust over callbacks. | `payments`, `gateway-sim` |
| **Departments** | Selection of candidates into posts by category rules. Notifications. | Designed (§2, Q2), **not built** at this level |

The ten invariants in the brief are the acceptance tests. At this level the runner checks five of them:

| # | Invariant (as checked) | Checker |
| --- | --- | --- |
| 1 | A fee is charged at most once per applicant | `runner/src/invariants/inv01-fees.ts` |
| 2 | No centre-shift is over capacity | `inv02-capacity.ts` |
| 3 | Every eligible applicant has exactly one seat, and accessibility needs are met | `inv03-one-seat.ts` |
| 4 | Every sheet is stored once, intact, read once, and scored; card generation is complete (scenario 4's form) | `inv04-sheets.ts`, `inv-4a-cards.ts` |
| 5 | Every mark can be traced to its key, its score and its sheet image | `inv05-traceability.ts` |

## 2. Conflicts and decisions

**Q1: provisional versus final result.** The brief conflicts with itself here:

- The helpdesk text talks about marks changing "between the provisional and the final result".
- Invariant 6 says nothing is published until every sheet is scored against the final key.

*Decision:* before the final key, the board publishes the provisional **key** and each candidate's own recorded responses, but never a result. "Why did my marks change?" is answered by a per-candidate diff of marks across key versions (`GET /candidates/:id/marks/history`). The diff is computed internally under every key version.

**Q2: selection into department posts.** This is designed now and built after the Strong level. The selection rules are versioned configuration data. Each post has:

- its department and total vacancies;
- a vertical split (UR/OBC/SC/ST/EWS);
- horizontal quotas (PwBD with sub-types, Women, ESM) kept inside each vertical category;
- category cutoffs;
- an open-merit migration switch, which is blocked when a relaxation was availed;
- a fallback chain for each seat type. For example, `PH-blind → PH-other → same-category general → carry forward`; OBC goes to carry forward; EWS lapses. Chains are checked for cycles when they are saved, and a dry run previews the result.

A cycle-level `selectionMode` is either `MERIT_ORDER_FILL` or `CANDIDATE_PREFERENCE`. The engine makes fixed, deterministic passes:

1. eligibility;
2. open seats;
3. vertical categories;
4. horizontal swaps;
5. fallback, repeated until nothing changes;
6. output, with a reason for each candidate and the configuration version.

The word "allocation" in this repository always means exam-centre seats. Filling posts is called "selection".

**C1: how seat data reaches admit-cards.** Allocation publishes the finalised run as chunked `allocation.seats_assigned` events (at most 5 000 seats each), then `allocation.finalised` with the seat count and output hash.

- Admit-cards builds its own seat projection. It starts generating only when it holds every chunk and its recomputed hash matches.
- Applicant names, dates of birth and photo references reach admit-cards as a projection of `applicant.registered`.
- Photo bytes stay in object storage, which is a shared file store, not registration's database.

**C2: authentication is built in from the start,** because graders attack the invariants through the documented interfaces.

- Registration issues HS256 JWTs. The key is generated at first start and never committed.
- There are five roles: `candidate`, `board-admin`, `hub`, `department`, `ops`.
- Every candidate-scoped route checks `token.sub === :candidateId`.
- The gateway signs callbacks with HMAC.
- The clock override and fault switches need the `ops` role **and** `FAULTS_ENABLED=true`. This is on in Compose and is documented as off in production.

**C3: the payment state machine reads invariant 1 strictly.** "Charged once" means captured once, not "captured twice and refunded".

- The gateway order ID is the intent ID, so a retry cannot open a second order.
- A timed-out intent stays `PENDING`, and the applicant cannot open another, until the reconciler's status query settles it: `SUCCESS → PAID`, or `FAILED/NOT_FOUND → EXPIRED`.
- The status query outranks callbacks.
- A second capture is still detected and raises a `double_capture` alarm that a refund is owed. The invariant checker treats any second capture as a failure.

**C4: answer keys are versioned as one key-set across all three shifts.** A key-set has a version (1, 2, 3, …) and a kind: `PROVISIONAL`, `REVISED` or `FINAL`.

- A key-set holds exactly 450 items: 150 questions × 3 shifts.
- It is published atomically.
- At most one key-set can be FINAL; a partial unique index enforces this.

This design prevents last year's failure, where a revised key reached two shifts but not the third. Every normalisation version is tied to exactly one key-set version.

**Allocation fairness.** The algorithm is a pure, deterministic function:

1. **Accessibility first.** Applicants who need a ground-floor seat or a scribe are sorted by `(applied_at, applicant_id)` and get suitable seats in their 1st, then 2nd, then 3rd preferred district.
2. **Everyone else**, in the same order. They take upper-floor seats first, so ground-floor seats stay free for those who need them.
3. **Within a district,** each applicant gets the lowest `(shift, centre_code)` that still has room.
4. **If all three preferred districts are full,** the applicant goes to the nearest district with room (by a fixed distance table) and is flagged.
5. **If an accessibility need cannot be met anywhere,** the whole run fails with a report. It never places that applicant upstairs.

Fairness here means that an earlier application gets an earlier-preferred district.

**Normalisation.**

- Uses the **population** standard deviation, over candidates who appeared (those with a scored sheet).
- Overall mean and SD are pooled across all shifts.
- Normalised mark = overall mean + overall SD × (raw − shift mean) / shift SD.
- Full precision internally; rounded half away from zero to 2 decimal places only at the end.
- A shift with SD = 0 fails the run with an alert, instead of dividing by zero.

A revised key renormalises **every** shift, because the overall mean and SD change.

**Other assumptions recorded as decisions:**

- A dropped question counts as an upheld objection for refunds (Strong level).
- A candidate signs in with application number and date of birth. 9 lakh bulk-seeded hashed passwords are infeasible to create.
- Sheets read after a recompute is DONE are scored against that key but get no normalised mark until the next key-set. Renormalising for each late sheet would move everyone's marks.

## 3. Architecture

```mermaid
flowchart LR
  UI[React status page via nginx edge :8080]
  GW[gateway-sim] -- signed callbacks --> PAY
  HUB[hub-sim] -- batches + sheet PNGs --> SCAN
  UI -->|/api/service/...| REG & PAY & ALLOC & CARDS & SCAN & SCORE

  REG[registration] -->|applicant.registered| RS[(Redis Streams)]
  PAY[payments] -->|fee.paid / fee.waived| RS
  RS --> ALLOC[allocation]
  ALLOC -->|allocation.seats_assigned x N, allocation.finalised| RS
  RS --> CARDS[admit-cards]
  CARDS -->|admitcard.generated| RS
  SCAN[scanning] -->|sheet.read / unreadable / duplicate_detected| RS
  RS --> SCORE[scoring]
  SCORE -->|key.published, marks.recomputed| RS

  ALLOC -. BullMQ .-> AW[allocation-worker]
  CARDS -. BullMQ .-> CW[admitcard-worker xN]
  SCAN -. BullMQ .-> IW[ingest-worker]
  SCORE -. BullMQ .-> SW[scoring-worker]

  PG[(Postgres: one schema + role per service)]
  S3[(SeaweedFS S3: photos, admit-cards, sheets)]
  CW --> S3
  SCAN --> S3
```

How events and jobs flow:

- **Within a service:** every state change and the event that announces it are written in **one Postgres transaction**, to the service's tables and its `outbox`. A relay inside the service then publishes outbox rows to Redis Streams (`events:<domain>`).
- **Between services:** consumers read through consumer groups. Each consumer inserts the event's `eventId` into its own `inbox` in the same transaction as its effect, so a redelivered event is a no-op. After five failed deliveries a message goes to `events:dlq` and an alert is logged.
- **Bulk work inside a service** goes through BullMQ. Job IDs are deterministic, a run table is the source of truth, and a reconciler re-enqueues work that a crash lost.

[events.md](events.md) lists every event, consumer and queue.

| Piece | Why it is separate |
| --- | --- |
| `registration` | Owns applicants and staff accounts, and issues tokens. Every other service needs its facts but must not read its tables. |
| `payments` | Money has its own state machine, gateway protocol and reconciler. Its failure modes (timeouts, late callbacks) must not leak into anything else. |
| `allocation` + `allocation-worker` | A 9 lakh run is minutes of CPU and bulk writes. The API stays responsive while the worker computes and writes. |
| `admit-cards` + `admitcard-worker` | PDF rendering is the most CPU-heavy work and the one that scales horizontally. It has its own seat and applicant projections. |
| `scanning` + `ingest-worker` | Uploads must be accepted fast and resumably. Reading a sheet is slower, retryable work. |
| `scoring` + `scoring-worker` | Key-sets, rescoring chunks and normalisation are long runs with their own state machine. |
| `gateway-sim`, `hub-sim` | External parties with fault switches, so scenarios can break them on purpose. |
| `runner` | Verification only. It uses a read-only database role across schemas and drives everything else through public and admin APIs. |

## 4. Decision records

**ADR-1: broker.** We chose **(A) a Postgres transactional outbox → Redis Streams for events, plus BullMQ for work queues.**

- **(A)** Redis is mandatory anyway. BullMQ gives retries with back-off, a failed set that acts as a dead-letter queue, priorities, rate limiting and stalled-job recovery. Redis is the weaker durable store, but the Postgres outboxes are the source of truth and can be replayed. Redis also runs with AOF on.
- **(B) RabbitMQ** has textbook semantics, but it is one more container, and delayed retry and rate limiting would be hand-built.
- **(C) Kafka or Redpanda** has a replayable log, but no priorities, is awkward as a job queue, and is the heaviest to run.
- **Postgres-only (pg-boss)** was dropped, because the brief asks for events on a broker.

**ADR-2: Drizzle over Prisma.** Drizzle is SQL-first. Row locks, `ON CONFLICT` idempotency, partial unique indexes, `FOR UPDATE SKIP LOCKED` and bulk `INSERT … SELECT` stay visible in the code that has to be explained live. Migrations are generated by drizzle-kit and applied by a small migrator of our own. Drizzle's own migrator always issues `CREATE SCHEMA`, which service roles are denied by design.

**ADR-3: one Postgres, one schema and one role per service.** Each service connects as its own role and can touch only its own schema. "No service reads another's database" is therefore enforced by Postgres grants, not by convention. The runner's `runner_ro` role is the only cross-schema reader, and it is read-only.

**ADR-4: outbox plus inbox everywhere.**

- The outbox makes "state and the events announcing it never disagree, even across a crash" structural: one transaction.
- The relay is at least once. A crash after `XADD` but before marking the row produces a duplicate.
- The inbox absorbs duplicates.
- Handlers are also written as upserts or conditional updates, so the effect is idempotent even without the inbox.

**ADR-5: key-set versioning** (see C4). Scores are stored per `(key_set_version, sheet_id)` and normalised marks per `(candidate, normalisation_version)`, so every version stays queryable and explainable. A revised key rescores only the shifts whose key changed. Unchanged shifts' scores are copied from the previous DONE version. Normalisation is redone for everyone.

**ADR-6: authentication in the base** (see C2). JWTs are verified in `@ph/shared` and enforced by route guards (`public`, `role(...)`, `ownCandidate`, `faults`). The web UI keeps the bearer token in `sessionStorage`. The APIs take bearer tokens, not cookies, so there is no CSRF surface. The cost is that an XSS could read the token for one tab session. The CSP blocks inline and third-party scripts to limit that risk.

**ADR-7: the simulated OMR layer.**

- `hub-sim` renders a real PNG of the answer grid. It embeds a machine-readable layer in the PNG: candidate ID, shift and 150 responses.
- The ingest worker decodes that layer. This stands in for optical reading and is documented as simulated.
- An unreadable or corrupted layer becomes `sheet.unreadable`.
- A decoded sheet ID that differs from the uploaded one is treated as unreadable.

**ADR-8: SeaweedFS instead of MinIO.** MinIO's community images can no longer be pulled. SeaweedFS speaks the S3 API, and the code uses only the generic AWS S3 SDK.

**ADR-9: workers are separate Compose services from the same image.** Each has its own entrypoint (`main.js worker`), so `--scale` and `kill` act on one worker kind. Crash testing uses a Redis fault switch (`fault:<worker>:crashAfterN`) that exits the worker in the middle of a job. Compose's `restart: unless-stopped` brings it back, and BullMQ's stalled-job recovery returns the job.

**Dependencies, and why each is here:**

- `express` 5: required stack.
- `drizzle-orm`, `drizzle-kit` and `pg`: ADR-2.
- `ioredis` and `bullmq`: ADR-1.
- `zod`: validation for every request and event.
- `pino` and `pino-http`: JSON logs with correlation IDs.
- `jose`: JWTs.
- `uuid`: UUIDv7 event and correlation IDs.
- `@aws-sdk/client-s3`: generic S3.
- `pdfkit` and `qrcode`: admit cards.
- `pngjs`: sheet images.
- `fast-check`: allocation property tests.
- `vitest` and `supertest`: tests.
- `react` and `vite`: required stack.

## 5. Scenarios

Every scenario is a module in `runner/src/scenarios/`. The runner (`runner scenario <n>`) and the end-to-end test suite (`runner/test/scenarios.e2e.test.ts`) use the same module.

| # | Scenario | Status | Automated test |
| --- | --- | --- | --- |
| 1 | Payment times out, then a duplicate success callback arrives, one an hour late | **Pass** | `scenario 1 passes`; `services/payments/test/` |
| 2 | Allocate 9 lakh: no overfill, accessibility met, re-run identical | **Pass** (20 000 in the suite; 940 004 measured, see operations.md) | `scenario 2 passes at 20 000 applicants`; allocation property and integration tests |
| 4 | Admit cards with the worker killed halfway: no gaps, no duplicates | **Pass** | `scenario 4 passes at 2 000 applicants`; `services/admit-cards/test/` |
| 7 | An upload breaks halfway and resumes; another hub uploads the same batch twice | **Pass** | `scenario 7 passes at 300 sheets`; `services/scanning/test/` |
| 10 | Revised key: 3 answers changed, 1 question dropped; rescore, renormalise, explain | **Pass** | `scenario 10 passes at 600 sheets`; `services/scoring/test/scoring.int.test.ts` |
| 3, 5, 6, 8, 9, 11–20 | Remaining brief scenarios | Not yet | — |

The demo flow (sign in, admit card, marks history) is covered by `runner/test/demo.e2e.test.ts` through the nginx edge.

## 6. Known limitations

- **Not built at this level:**
  - notifications (SMS, WhatsApp, department) and their verification;
  - objections and refunds;
  - result publication and its read model;
  - the manual review queue for unreadable or duplicate sheets;
  - priority reissue and photo updates (`applicant.photo_updated`, `admitcard.invalidated`);
  - centre cancellation;
  - the selection engine (Q2);
  - public deployment.
- **Some events have no consumer yet:** `admitcard.generated`, `sheet.unreadable`, `sheet.duplicate_detected`, `key.published` and `marks.recomputed`. They are published for the Strong-level features: notifications, the review queue and results.
- **Event projection is the slowest stage at full scale.** About 730–1 400 events/s per service, so seeding 9 lakh applicants takes about 21 minutes. Batching the inbox would fix this.
- **Admit-card throughput scales sub-linearly,** because the workers share Postgres and S3 writes. 9 lakh cards take about 100 minutes with 4 workers.
- **Sign-in is throttled only per client address** at the edge (10 a minute, burst 5, then 429), because candidates sign in with their date of birth. A distributed guesser is not stopped; a real deployment would add OTP sign-in.
- **A second sheet for a candidate is parked, not reviewed in-app.** It fails loudly and lands in the `events:dlq` stream with an alert; the review queue that would resolve it is a Strong-level feature.
- **A hub can upload a sheet into any batch** whose manifest lists it. Batch ownership by hub is not checked on sheet upload.
- **Allocation has no queued-run reconciler.** If the enqueue fails right after a run row is written, the run stays `QUEUED` until it is started again. Admit-cards, scanning and scoring do have reconcilers.
- **hub-sim keeps runs in memory.** A hub-sim restart forgets in-flight uploads; scanning remains the system of record.
- **Late sheets get no normalised mark.** A sheet read after a recompute is DONE gets a raw score but no normalised mark until the next key-set.
- **Bulk-seeded applicants share one placeholder photo** object.
- **The ops page is read-only.** Runs are started through the API.

## 7. AI usage and how it was checked

The code and documents were written with Claude Code (Anthropic), working from a brief-derived spec and a task-by-task plan that are both in `docs/superpowers/`. Checks on that output:

- **Tests first.** Each task's tests were written first and seen failing before the implementation, with one exception noted in the build log: scanning's integration test RED run was skipped.
- **Real infrastructure.** Integration tests and scenarios run against real Postgres, Redis and S3 in containers. Nothing is mocked for scenario coverage.
- **Full-stack runs.** The full suite (`runner test`) was run from empty volumes before each feature commit.
- **Recorded decisions.** Deviations from the plan were recorded as decisions with their reasons and costs. Several plan errors were caught this way, for example a wrong expected score (595, not 596) and timeouts sized for the wrong scale.
- **Database constraints first.** Invariants are enforced by the database where possible (unique indexes, CHECK constraints, conditional updates), so they do not rely on generated application code being right.
- **Derived from code, then reviewed.** The event catalogue and OpenAPI file were derived from the code and linted with Redocly. A separate review on the most capable model read the whole branch before submission.
