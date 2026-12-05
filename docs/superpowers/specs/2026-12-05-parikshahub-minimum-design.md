# ParikshaHub — Design (Minimum level, with hooks for Strong/Outstanding)

Date: 2026-12-05 · Status: draft for approval

## 1. Intent and why

This is the Algohire take-home (Software Engineer, Full Stack). We build **ParikshaHub**, the exam platform for a
fictional recruitment board with 9 lakh applicants, 450 centres, 3 shifts and paper OMR sheets. The graders weigh,
in order: **correctness under failure** (10 invariants, attacked with their own scenarios), architecture, problem
understanding, tests/scenario runner/load test, judgement, code quality. Screens barely count.

Plan and deadlines (IST):
- **Minimum level**: by tonight (5 Dec) or early 6 Dec. *This document covers it in full.*
- **Strong level**: next, during 6 Dec.
- **Outstanding** (as much as fits): by 6 Dec, 6 pm. Hard deadline 6 Dec, 11:59 pm (last commit before it counts).

The guiding principle, from the brief: an honest, working minimum beats an ambitious submission that doesn't run.

## 2. Goals, non-goals, anti-goals

**Goals (minimum level)**
1. `docker compose up` from a fresh clone starts every service, worker, data store, broker, object store,
   simulator and demo data. Nothing else installed besides a container runtime.
2. ≥3 services and ≥2 kinds of worker, communicating only through events and queues (we will have 6 services, 4 worker kinds).
3. Scenarios **1, 2, 4, 7, 10** work, each has an automated test, and each runs through the scenario runner
   (one command, seedable, injects faults, then checks all invariants that apply).
4. `docs/solution.md` with derived requirements, conflicts and decisions, architecture diagram, decision records,
   a scenario pass/fail table, known limitations, and AI-usage notes. Also `README.md`, `docs/events.md`,
   `docs/openapi.yaml` kept up to date as we build.

**Non-goals for this phase** (designed for, built later): notifications (SMS/WhatsApp/department), objections and
refunds, result publication and its read model, the manual review queue, priority reissue, centre cancellation,
the post/category **selection engine** (Q2), public deployment, any UI beyond a plain status page.

**Anti-goals** (failure even if it "works")
- Anything that only runs on this laptop or needs manual steps after a fresh clone.
- An invariant that holds only on the happy path, or is enforced only in application code where the database could enforce it.
- Tests that mock the broker or database for scenario coverage; scenarios run against the real running stack.
- Docs that claim more than the tests prove.

## 3. Constraints

- Stack fixed by the brief: React + Vite; Node.js + Express + TypeScript; PostgreSQL with **Drizzle** and real migrations; Redis; S3-compatible store (**MinIO**); broker of our choice.
- "No service reads another's database." "A service's state and the events it announces must never disagree, even across a crash." "Consumers cope with duplicate, late, out-of-order and older/newer-shape messages." "Time can be told to the system." "Every request, job and event traceable from one ID."
- Repo must be public with no secrets and no real personal data. The brief PDF is **not** committed (gitignored).
- Every added dependency must be defensible.

## 4. Approaches considered (backbone)

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| **A** | **Postgres transactional outbox → Redis Streams (events) + BullMQ (work queues)** | No new infrastructure (Redis is mandatory anyway). BullMQ gives retries with back-off, failed-job set (DLQ), job priorities, rate limiter, stalled-job recovery out of the box. Redis is a weaker durable store, mitigated because Postgres outboxes are the source of truth and can be replayed. | **Chosen** |
| B | Postgres outbox → RabbitMQ | Textbook broker semantics (DLX, native priority queues, acks). One more container; delayed retry and rate limiting are hand-built — costly on this timeline. | Rejected for time |
| C | Kafka / Redpanda | Replayable log suits versioning and rebuilds, but no priorities, awkward as a job queue, heaviest to run and deploy. | Rejected |
| — | Postgres-only (pg-boss) | Fewest moving parts, but the brief says "events on a broker"; hard to defend. | Dropped |

ORM: **Drizzle** (chosen over Prisma) — SQL-first, so row locks, `ON CONFLICT` idempotency, partial unique indexes,
`FOR UPDATE SKIP LOCKED` and `COPY`-style bulk inserts are visible in code that must be explained live.

## 5. Decisions already made in conversation

- **Q1 — provisional vs final result (brief conflict).** The helpdesk talks about marks changing "between the provisional
  and the final result"; invariant 6 says nothing is published until every sheet is scored against the final key.
  **Decision:** before the final key, the board publishes only the provisional *key* and each candidate's own recorded
  responses, never a result. "Why did my marks change" is answered by a per-candidate diff of marks across key
  versions (provisional key → final key). Recorded as a decision record in `docs/solution.md`.
- **Q2 — selection of candidates into department posts.** Will be **configuration-driven, versioned data**: per post —
  department, name, total vacancies, vertical split (UR/OBC/SC/ST/EWS, sub-groups allowed), horizontal quotas
  compartmentalised inside vertical categories (PwBD with disability sub-types, Women, ESM), category cutoffs,
  open-merit migration switch (blocked if relaxation availed), and per-seat-type **fallback chains** for unfilled seats
  (e.g. `PH-blind → PH-other → same-category-general → carry-forward`; OBC → carry-forward; EWS → lapse), cycle-free
  validated on save, with a dry-run preview. Cycle-level `selectionMode`: `MERIT_ORDER_FILL` | `CANDIDATE_PREFERENCE`.
  Engine = fixed deterministic passes (eligibility → open seats → vertical → horizontal swaps → fallback to fixed point
  → output with per-candidate reason + config version). **Built only after Strong level.** For the minimum phase we only
  document this design in `docs/solution.md`.
- Word "allocation" means **exam-centre seat allocation** (brief's usage). Post filling is called **selection**.
- Assumptions documented as decisions (not emailed to Algohire):
  - All 3 preferred districts full → nearest district with free capacity by a fixed district-distance table; flagged.
  - Normalisation uses **population** SD, over candidates who **appeared** (have a scored sheet), pooled across all shifts
    for the overall mean/SD; full precision internally; round half-away-from-zero to 2 dp only at the end.
    A shift with SD = 0 is a hard error (normalisation run fails, alert) rather than a division by zero.
  - A dropped question counts as an upheld objection for refunds (Strong level).
  - Scenario runner and demo use a `--scale` factor; full-scale numbers live in `docs/operations.md`.
- **Commits**: Claude commits at the end of each finished task, conventional commit messages (the user's earlier
  global no-commit rule was removed on 2026-12-05). No push until the user creates the public GitHub remote and asks.

### 5.1 Calls made after the builder check (Claude's calls — user to confirm while reading)

- **C1 — How seat data reaches admit-cards.** Allocation publishes the finalised run as **chunked events**
  `allocation.seats_assigned v1 { runId, allocationVersion, chunkIndex, chunkCount, seats[≤5,000], chunkHash }`
  (≈180 messages for 9 lakh) and then `allocation.finalised { runId, allocationVersion, seatCount, outputHash }`.
  Admit-cards builds its own seat projection; it starts generation only when it holds all `chunkCount` chunks and its
  recomputed hash equals `outputHash`. Names, DOB, photo object key and photo version reach admit-cards as a projection
  built from registration's `applicant.registered` / `applicant.photo_updated` events. Photo **bytes** stay in object
  storage; registration grants admit-cards read access to the `photos` bucket only (object storage is a file store, not
  registration's database — documented as a decision record).
- **C2 — Authentication is in the skeleton, not later**, because graders attack invariant 10 through the documented
  interfaces. A small `auth` module in `@ph/shared`: JWTs (HS256, secret from env, generated at `compose up`, never
  committed) issued by `registration` for demo logins. Roles: `candidate`, `board-admin`, `hub`, `department`, `ops`.
  Every candidate-scoped route checks `token.sub === :candidateId`. Simulator→platform calls use per-hub / gateway HMAC
  keys. Clock override and fault switches require `ops` **and** `FAULTS_ENABLED=true` (on in compose/demo, documented
  as off in production). OpenAPI declares security schemes from day one.
- **C3 — Payment state machine (Scenario 1), strict reading of invariant 1: "charged once" means captured once, not
  "captured twice and refunded".** The gateway order ID **is** the intent ID, so a retry can never create a second
  order. A timed-out intent stays `PENDING` (applicant cannot open another) until the reconciler's status query settles
  it: `SUCCESS → PAID`, `FAILED/NOT_FOUND → EXPIRED` (only then may a new intent open). The "second capture ⇒ refund"
  path stays only as a defensive alarm if the gateway misbehaves; the invariant checker treats any second capture as a failure.
- **C4 — Answer keys are versioned as one key-set across all three shifts.** A `key_set_version` (1, 2, 3…, kind
  `PROVISIONAL | REVISED | FINAL`, many revisions allowed, exactly one FINAL, published atomically) contains the key for
  every shift. This directly prevents last year's "revised key applied to two shifts but not the third". Scores are
  computed (internally, never published per Q1) under every key-set version; each `normalisation_version` is tied to
  exactly one key-set version. Scenario 10 publishes a `REVISED` key-set; "affected" = every sheet in any shift whose key
  changed (drop affects all of that shift), and normalisation is recomputed for **all** shifts because the overall
  mean/SD changes. The marks-history diff compares any two key-set versions, default provisional → latest.

## 6. Architecture

### 6.1 Runtime pieces (all in docker compose)

| Piece | Kind | Owns (Postgres schema) | Notes |
|---|---|---|---|
| `registration` | service | `registration` — applicants, district prefs, accessibility needs, photo refs, application time | Emits `applicant.registered`, `applicant.photo_updated` |
| `payments` | service | `payments` — payment intents, gateway attempts, raw callbacks, fee status, waivers | Emits `fee.paid`, `fee.waived` |
| `allocation` | service + **allocation worker** | `allocation` — centres, centre-shift capacity (total, ground-floor, scribe), eligible-applicant projection, runs, seats | Emits `allocation.seats_assigned` (chunked) then `allocation.finalised` (see C1) |
| `admit-cards` | service + **admit-card worker** | `admitcards` — card records, generation runs, applicant/photo projection | PDFs in MinIO. Emits `admitcard.generated`, `admitcard.invalidated` |
| `scanning` | service + **ingestion (OMR read) worker** | `scanning` — batches, manifests, sheets, upload observations, read results | Images in MinIO. Emits `sheet.read`, `sheet.unreadable`, `sheet.duplicate_detected` |
| `scoring` | service + **scoring worker** | `scoring` — answer-key versions, scores per (sheet, key version), normalisation versions, normalised marks, recompute runs | Emits `key.published`, `marks.recomputed` |
| `outbox-relay` | process (one per service, inside the service) | — | Publishes outbox rows to Redis Streams |
| `gateway-sim` | simulator | own memory/Redis | Payment gateway with fault switches |
| `hub-sim` | simulator | — | Scanning hub: generates sheets, uploads, with fault switches |
| `postgres`, `redis` (AOF on), `minio` | infra | — | One Postgres container, **one schema + one DB role per service**; each role can only touch its own schema |
| `edge` (nginx) | infra | — | One public origin routing `/api/<service>` and serving the plain React UI |
| `runner` | tool | read-only role across schemas | Scenario runner + invariant checker + tests. Read-only cross-schema access is for verification tooling only, never used by services |

Six services, four worker kinds. Workers are separate compose services from their owning API process (same codebase
package, different entrypoint) so each scales independently: `docker compose up --scale admitcard-worker=4`.

### 6.2 Shared package `@ph/shared`

- **Clock**: `clock.now()` everywhere. Real time by default; a test/runner-controllable offset or frozen time stored in
  Redis (`clock:override`), settable via a guarded admin endpoint on every service. Never `Date.now()` in domain code.
- **Correlation**: `AsyncLocalStorage` context with `correlationId` (from `X-Correlation-Id` or new UUIDv7), propagated
  into event envelopes, BullMQ job data, logs (pino JSON). `causationId` = the event/job that caused this one.
- **Event envelope** (validated with zod):
  `{ eventId (uuidv7), type, version, occurredAt, producer, correlationId, causationId, aggregateId, payload }`.
- **Outbox writer**: `withOutbox(tx, event)` inserts into `<schema>.outbox` in the **same transaction** as the state change.
- **Outbox relay**: loop; `SELECT … FOR UPDATE SKIP LOCKED LIMIT n` unpublished rows in id order → `XADD events:<domain>` →
  mark `published_at`. At-least-once (crash after XADD before mark ⇒ duplicate, handled by consumers). Outbox rows are
  **kept forever** — they are the service's event history used for rebuilds (Scenario 18 later).
- **Consumer**: Redis Streams consumer groups (`XREADGROUP`). Each consumer inserts `eventId` into its own
  `<schema>.inbox(event_id PK)` **in the same transaction** as its effect; conflict ⇒ already processed ⇒ ack and skip.
  Pending messages of dead consumers reclaimed with `XAUTOCLAIM` after an idle timeout. After `maxDeliveries` (5) the
  message is copied to `events:dlq` with the error, acked, and an alert log line is emitted.
- **Versioned events**: each event type has a zod schema per version and an **upcaster** chain old→new; consumers
  upcast before handling; unknown newer versions are parked to DLQ, not crashed on. (Needed fully for Scenario 17; the
  mechanism exists from day one because it is cheap.)
- **Queues**: BullMQ helpers with standard options — attempts 5, exponential back-off from 1 s, `removeOnComplete` with
  retention, failed set = DLQ per queue, deterministic `jobId` for idempotent enqueue, stalled-job recovery on.
- **Auth**: JWT verification middleware + role/ownership guards (see C2).
- **Fault switches** for workers: `fault:<worker>:crashAfterN` key in Redis; the worker `process.exit(137)`s mid-job
  after N jobs. Compose `restart: unless-stopped` brings it back. The runner uses this to kill workers without needing
  the Docker socket; manual `docker compose kill <worker>` works too (used in the video).

### 6.3 Events vs queues — the rule

- **Events** (Redis Streams) carry facts between services: "fee paid", "allocation finalised", "key published".
- **Queues** (BullMQ) carry bulk/slow work *inside* one service: render this card, read this sheet, score this chunk.
- A service turns an event into jobs. Enqueueing uses deterministic job IDs and is backed by a run table, so a crash
  between "event consumed" and "jobs enqueued" is recovered by a **reconciler** that re-enqueues missing jobs from the
  run table (BullMQ ignores duplicate job IDs).

## 7. Scenario designs (minimum level)

### Scenario 1 — Payment: timeout, then duplicate success callback (one an hour late) — Invariant 1
- `POST /payments/intents` for an applicant: at most one open intent per applicant (partial unique index on
  `(applicant_id) WHERE status IN ('CREATED','PENDING')`); a second call returns the existing intent (idempotency-key header also honoured).
- Fee captured at most once: `fee_status(applicant_id PK, status, intent_id)`; capture is `UPDATE … WHERE status <> 'PAID'`.
  Raw callbacks stored with unique `(gateway_txn_id, callback_hash)`; duplicates are acknowledged 200 and ignored.
- Callback authenticity: HMAC signature from the simulator, verified.
- Callback and status query disagree: **status query is authoritative**. A callback moves the intent to
  `CALLBACK_RECEIVED`, then a status query confirms before `PAID`. A **reconciler** (clock-driven) queries status for
  intents pending longer than 2 min. Gateway order ID = intent ID; timed-out intents stay `PENDING` until settled
  (full state machine in C3).
- Gateway simulator switches: `timeoutOnCreate`, `duplicateCallback`, `delayCallbackMs` (an hour, made instant by advancing the clock), `statusDisagrees`.
- Test: advance clock 1 h, deliver late callback, assert exactly one `fee.paid` event and one PAID record.

### Scenario 2 — Allocate 9 lakh: no overfill, accessibility met, re-run identical — Invariants 2, 3
- Input snapshot: eligible applicants (paid or waived — from `fee.*` events) and centre-shift capacities. Snapshot is
  frozen into the run (`input_hash` stored).
- Algorithm (pure function, `algorithmVersion` stored):
  1. **Pass 1 — accessibility**: applicants needing ground-floor (and/or scribe) sorted by `(applied_at, applicant_id)`;
     each takes a ground-floor (scribe-capable if needed) seat in their 1st, then 2nd, then 3rd preference district.
  2. **Pass 2 — everyone else** sorted by `(applied_at, applicant_id)`; each takes a seat in 1st → 2nd → 3rd preference
     district, using non-ground-floor seats first, then leftover ground-floor seats.
  3. Within a district, centre-shift chosen deterministically: lowest `(shift, centre_code)` with remaining capacity
     (fills shifts in order; documented as fairness = "earlier application gets an earlier-preferred district").
  4. All 3 full → nearest district with capacity (fixed distance table), flagged `FALLBACK_DISTRICT`.
  5. Accessibility need that cannot be met anywhere → run **fails** with a report (never silently placed on an upper floor).
- Database enforces invariants regardless of code: `seat(run_id, centre_id, shift, seat_no)` unique with
  `CHECK (seat_no BETWEEN 1 AND capacity)` (capacity copied into the row from the snapshot), and unique `(run_id, applicant_id)`.
- Worker computes in memory, writes seats in batches inside the run; run becomes `FINALISED` only when written count
  equals applicant count; one active finalised run per exam (pointer row updated atomically) → `allocation.finalised`.
- Re-run on same snapshot ⇒ identical `output_hash` (sorted seat list hash). Test compares hashes and spot-checks rows.
- Property test (fast-check): random applicant/centre sets ⇒ no overfill, one seat each, accessibility honoured, deterministic.

### Scenario 4 — Admit cards for 9 lakh; worker killed halfway; no gaps, no duplicates
- On `allocation.finalised` (with all seat chunks held and hash verified, C1): create `generation_run` and one `admit_card` row per candidate
  (`candidate_id, allocation_version, photo_version, status=PENDING`), unique `(candidate_id, allocation_version, photo_version)`;
  enqueue jobs with `jobId = card:<candidate>:<allocVer>:<photoVer>` in chunks.
- Worker: render PDF (photo, centre, shift, QR with a signed token `cardId+version`), upload to MinIO at a deterministic
  key `admit-cards/<candidate>/<allocVer>-<photoVer>.pdf` (overwrite-safe), then `UPDATE … SET status='GENERATED' WHERE status='PENDING'`.
- Killed mid-job ⇒ BullMQ stalled-job recovery re-runs it; deterministic key + conditional update ⇒ no duplicates.
- **Gap reconciler**: periodically (and at run end) finds `PENDING` cards with no live job and re-enqueues. Run is
  `COMPLETE` only when `count(GENERATED) = expected`.
- Superseded card (new photo/allocation version) ⇒ old row `INVALIDATED` (QR check shows invalid — full in Strong level).
- Test: start run, crash worker after N jobs via fault switch, wait for completion, assert counts, uniqueness, every object present in MinIO.
- Default scale in runner: 20k cards (configurable); full-scale throughput measured and reported in `operations.md`.

### Scenario 7 — Upload breaks halfway and resumes; another hub uploads the same batch twice — Invariant 4
- Protocol: `POST /batches` with hub-provided `batchId` and manifest `[sheetId, sha256]` (idempotent on `batchId`);
  `PUT /batches/:id/sheets/:sheetId` with image bytes; `GET /batches/:id` returns received sheet IDs so the hub resumes
  with only missing ones.
- Sheet identity is the **printed sheet ID** (globally unique), not the upload. First upload with matching hash stores
  the image at `sheets/<sheetId>/<sha256>.png` and enqueues an ingestion job (`jobId = read:<sheetId>:<sha256>`).
  Same sheet, same hash again (retry or other hub) ⇒ recorded as an upload observation, no new work.
  Same sheet, **different** hash ⇒ `sheet.duplicate_detected`, flagged for a human, never auto-scored twice.
- Batch `COMPLETE` when every manifest sheet received; partially received batches stay resumable indefinitely.
- Hub simulator switches: `breakAfterN`, `uploadBatchTwice`, `corruptImage`, `unreadable`, `slowNetwork`.
- Sheet "image": the simulator renders a PNG of the OMR grid and embeds a machine-readable layer (candidate ID, shift,
  150 responses) in the PNG. The ingestion worker decodes that layer — this stands in for real OMR and is documented as
  simulated. `unreadable` drops the layer ⇒ `sheet.unreadable` (review queue proper is Strong level).

### Scenario 10 — Revised key: 3 answers changed, 1 question dropped; rescore, renormalise, explain — Invariant 5
- Answer key = versioned data as one **key-set across all shifts** (C4):
  `key_set_version(version, kind PROVISIONAL|REVISED|FINAL, published_at, reason)`,
  `key_item(key_set_version, shift, q_no, correct_options[], dropped bool)`. Multiple correct options supported.
- Score row: unique `(sheet_id, key_set_version)`; holds raw score, counts (correct/wrong/blank), image object key + hash,
  key-set version. Scoring a sheet twice against the same version is impossible by constraint (Invariant 4).
- `key.published` (revised) ⇒ `recompute_run` state machine in scoring:
  `RESCORING → NORMALISING → DONE` (or `FAILED` with reason after retries; alert). Rescore jobs per chunk of 1,000 sheets
  of the affected shift, `jobId = rescore:<run>:<chunk>`; chunk completion recorded in `recompute_chunk` (idempotent).
  When all chunks done ⇒ one normalisation job ⇒ new `normalisation_version` (stats per shift + overall, inputs listed by key version)
  ⇒ `normalised_mark(candidate, key_version, norm_version, value)` ⇒ `marks.recomputed`.
- Explanation API: `GET /candidates/:id/marks/history` returns per-version marks and the per-question diff
  ("Q17: key B→C, you answered C: −0.25 → +1"; "Q42 dropped: +1 to everyone") plus normalisation inputs.
- Crash mid-rescore is safe by the same constructs (Scenario 11, Strong level, comes almost for free).

## 8. Testing and the scenario runner

- **Unit** (vitest): allocation algorithm, scoring, normalisation, payment state machine, key diff.
- **Property** (fast-check): allocation invariants 2–3 over random inputs; outbox/inbox dedupe under random redelivery.
- **Scenario tests**: each scenario is a module `scenarios/sNN-*.ts` with `setup / injectFaults / act / awaitQuiescence / check`.
  The same module is used by the vitest suite and by the runner.
- **Runner**: `docker compose run --rm runner scenario <n|all> --seed <s> --scale <k>`. Seeded data generation;
  ends by running **every invariant checker that applies** and prints a pass/fail table; non-zero exit on failure.
- **Invariant checkers**: SQL/API queries per invariant (e.g. no centre-shift with seats > capacity; no applicant with
  >1 PAID; every score row's image object exists; etc.).
- Load test for result lookups: Strong level (k6 container).

## 9. Build order (minimum) and why

1. **Skeleton**: monorepo (pnpm workspaces), compose with infra, `@ph/shared` (clock, correlation, envelope, outbox, relay, inbox, queues), one migration per service, a single `test` command. *Everything else depends on it.*
2. **registration + payments + gateway-sim → Scenario 1.** Small domain that proves outbox → stream → consumer end to end.
3. **allocation → Scenario 2.** Pure algorithm + DB-enforced capacity; largest-scale data generation.
4. **admit-cards → Scenario 4.** First BullMQ bulk run with crash recovery; also the video scenario.
5. **scanning + hub-sim + ingestion → Scenario 7.**
6. **scoring + keys + normalisation → Scenario 10.**
7. **Runner polish + docs** (solution, events, openapi, README), commit.

Risk: this is a lot for one night. If time runs short, cut UI first, then scale of seeded data, never the invariants.

## 10. Left to the builder

Exact folder names; HTTP route naming beyond what's stated; pino/zod/vitest/fast-check/pdfkit/qrcode/pngjs library
choices (each must be justified in `solution.md`); chunk sizes; retry timings beyond stated defaults; the district
distance table contents in demo data; demo data generator details; plain UI layout.
