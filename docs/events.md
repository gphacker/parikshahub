# ParikshaHub events and queues

Reference for every event exchanged between services and every BullMQ queue. It is derived from the code
(`packages/shared/src/*.ts` and each service's `src/`); where intent and code differ, this document describes the code.

## 1. Mechanics

### Envelope

Every event is wrapped in the envelope built by `makeEnvelope` (`packages/shared/src/envelope.ts`):

| Field | Type | Notes |
|---|---|---|
| `eventId` | string (UUIDv7) | Unique per event. This is the dedupe key for consumers. |
| `type` | string | For example `fee.paid`. |
| `version` | integer >= 1 | Payload schema version. Every event is currently at version 1. |
| `occurredAt` | ISO timestamp | From the service clock (`clock.now()`), which honours the clock override. |
| `producer` | string | `SERVICE_NAME` environment variable, `unknown` if unset. |
| `correlationId` | string | From the request or job context, or a fresh UUIDv7. |
| `causationId` | string, optional | Present when produced inside a consumer handler (the consumed `eventId`) or a BullMQ job (the job id). |
| `aggregateId` | string | Entity the event is about (applicant id, run id, sheet id, key-set version). |
| `payload` | object | Validated against the schema for `type` and `version`. |

### Transactional outbox, relay and Redis Streams

1. A producer inserts the event into its own `<schema>.outbox` table in the same Postgres transaction as the state
   change (`enqueueEvent` / `enqueueEvents`). The outbox row stores `stream` and the whole envelope.
2. A relay (`startRelay`, one per service API process) loops every 100 ms: it selects up to 500 unpublished rows
   `ORDER BY id ... FOR UPDATE SKIP LOCKED`, `XADD`s them in one Redis `MULTI` (single field `env` holding the envelope
   JSON), then sets `published_at` in the same transaction. On failure it backs off 100 ms, doubling to at most 5 s.
3. Delivery is at-least-once. A crash between `XADD` and the `published_at` update republishes the batch, so consumers
   must (and do) dedupe by `eventId`. Outbox rows are kept after publishing as the service's event history.

Streams (`STREAMS` in `catalog.ts`): `events:registration`, `events:payments`, `events:allocation`,
`events:admitcards`, `events:scanning`, `events:scoring`. Dead letters go to `events:dlq`.

### Consumers, inbox and retries

`startConsumer` (`packages/shared/src/consumer.ts`) reads with `XREADGROUP` (batch 200, 500 ms block).

- **Group creation.** Groups are created with `MKSTREAM` at `$` (new messages only) unless `CONSUME_FROM_START=true`
  (or `fromStart`), in which case they start at `0`. Events published before a group exists are therefore not seen by a
  group created without `CONSUME_FROM_START`.
- **Inbox.** For each message with a registered handler the consumer inserts `(consumer = group, eventId)` into
  `<schema>.inbox` (primary key `(consumer, eventId)`, `ON CONFLICT DO NOTHING`) in the same transaction as the handler's
  effect. If the insert returns no row the event was already applied and the handler is skipped. A batch is processed in one
  transaction; if it fails, each message is retried alone in its own transaction.
- **Messages without a handler** for their type are acknowledged without an inbox row (no effect).
- **Retries and DLQ.** A message whose handler throws is not acknowledged. A per-message counter in the Redis hash
  `deliveries:<group>` (24 h TTL) is incremented on each failure. At 5 failures (`maxDeliveries` default 5) the message is
  copied to `events:dlq` with fields `env` (raw envelope), `group`, `stream`, `error`, then acknowledged, and an
  `alert: true` error is logged. Unacknowledged messages idle for 30 s (`claimIdleMs`) are taken over with `XAUTOCLAIM`,
  checked at least every 10 s, so messages of a crashed consumer are retried by another one.
- **Immediate dead-lettering** (no retries): unparseable JSON, an envelope that fails the envelope schema, a payload that
  fails the schema for its version, and an event whose `version` is newer than the latest this build knows
  (`newer-version`).
- **Unknown `type`** (not in the registry): acknowledged and dropped.

### Versioned schemas and upcasting

`defineEvent` (`packages/shared/src/events.ts`) registers one zod schema per version and requires an upcaster for every
version below the latest. `parseEvent` validates the payload against the schema of the envelope's own version, then runs the
upcaster chain to the latest version, so handlers always receive the latest shape. All events in `catalog.ts` currently
have a single version (1) and no upcasters; the mechanism is in place but unused.

## 2. Events

Consumers run in the services named below; "group" is the consumer-group name and the inbox `consumer` value. Only
`allocation` (group `allocation`), `payments` (`payments`), `admit-cards` (`admitcards`) and `scoring` (`scoring`) consume
events. `registration` and `scanning` consume none, and the simulators (gateway-sim, hub-sim) neither emit nor consume
events.

All consumers are idempotent first through the inbox `eventId` check; the "Idempotency" column adds the handler-level
constraint that also makes a replay with a new `eventId` for the same entity safe.

### Summary

| Event | v | Producer | Stream | Consumers |
|---|---|---|---|---|
| `applicant.registered` | 1 | registration | `events:registration` | payments, allocation, admit-cards |
| `fee.paid` | 1 | payments | `events:payments` | allocation |
| `fee.waived` | 1 | payments | `events:payments` | allocation |
| `allocation.seats_assigned` | 1 | allocation | `events:allocation` | admit-cards |
| `allocation.finalised` | 1 | allocation | `events:allocation` | admit-cards |
| `admitcard.generated` | 1 | admit-cards | `events:admitcards` | none |
| `sheet.read` | 1 | scanning | `events:scanning` | scoring |
| `sheet.unreadable` | 1 | scanning | `events:scanning` | none |
| `sheet.duplicate_detected` | 1 | scanning | `events:scanning` | none |
| `key.published` | 1 | scoring | `events:scoring` | none |
| `marks.recomputed` | 1 | scoring | `events:scoring` | none |

### applicant.registered (v1)

- **Producer:** registration. Emitted by `POST /applicants` (one event) and `POST /admin/applicants/bulk` (one per
  applicant), in the same transaction as the applicant insert. `aggregateId` = applicant id.
- **Stream:** `events:registration`.

| Field | Type |
|---|---|
| `applicantId` | string |
| `name` | string |
| `dob` | string `YYYY-MM-DD` |
| `districtPrefs` | tuple of 3 strings (district ids such as `D01`; distinct at the producer) |
| `needsGroundFloor` | boolean |
| `needsScribe` | boolean |
| `waiverEligible` | boolean |
| `appliedAt` | string (ISO timestamp) |
| `photo` | object `{ key: string, version: integer > 0 }` |

| Consumer | Action | Idempotency |
|---|---|---|
| payments | Inserts a `payments.fee_account` row: `WAIVED` if `waiverEligible`, else `UNPAID`. If the row was newly inserted and `waiverEligible`, emits `fee.waived` through its own outbox. | Inbox; `fee_account` primary key `applicantId` with `ON CONFLICT DO NOTHING`; `fee.waived` is emitted only when the insert actually created the row. |
| allocation | Upserts `allocation.applicant_proj` (`appliedAt`, `prefs`, `needsGroundFloor`, `needsScribe`, `registered = true`). | Inbox; upsert on primary key `applicantId`, setting only the columns this event owns (so ordering against fee events does not matter). |
| admit-cards | Upserts `admitcards.applicant_proj` (`name`, `dob`, `photoKey`, `photoVersion`). | Inbox; upsert on primary key `applicantId`. |

### fee.paid (v1)

- **Producer:** payments, in `settle()` (called from the gateway callback handler and from the reconciler) when the gateway
  status query returns `SUCCESS` and the capture row is newly inserted. `aggregateId` = applicant id.
- **Stream:** `events:payments`.

| Field | Type |
|---|---|
| `applicantId` | string |
| `intentId` | string |
| `amountPaise` | integer (50,000, the fixed fee) |
| `paidAt` | string (ISO timestamp) |

| Consumer | Action | Idempotency |
|---|---|---|
| allocation | Upserts `applicant_proj` with `feeOk = true`. | Inbox; upsert on `applicantId` setting only `feeOk`. |

Producer-side idempotency: `payments.capture` has primary key `applicantId` (and unique `intentId`, `gatewayTxnId`); the event
is emitted only when the capture insert succeeds, so concurrent or repeated settlement emits at most one `fee.paid` per
applicant. A second capture for a different intent raises a `double_capture` alarm and emits no event.

### fee.waived (v1)

- **Producer:** payments, from two places: the `applicant.registered` handler (waiver-eligible applicants), and
  `POST /admin/fees/bulk-waive` (rows newly created or moved from `UNPAID` to `WAIVED`). `aggregateId` = applicant id.
- **Stream:** `events:payments`.

| Field | Type |
|---|---|
| `applicantId` | string |
| `waivedAt` | string (ISO timestamp) |

| Consumer | Action | Idempotency |
|---|---|---|
| allocation | Upserts `applicant_proj` with `feeOk = true`. | Inbox; upsert on `applicantId` setting only `feeOk`. Several `fee.waived` events for one applicant are harmless. |

### allocation.seats_assigned (v1)

- **Producer:** allocation, in `finalise()`. Seats of one finalised run are split into chunks of at most 5,000 ordered by
  `(centreId, shift, seatNo)`; one event per chunk (at least one, even with zero seats). All chunks, the closing
  `allocation.finalised`, the active-allocation pointer and the run status commit in one transaction under an advisory lock.
  `aggregateId` = run id.
- **Stream:** `events:allocation`.

| Field | Type |
|---|---|
| `runId` | string (UUID) |
| `allocationVersion` | integer > 0 |
| `chunkIndex` | integer >= 0 |
| `chunkCount` | integer > 0 |
| `seats` | array of seat |
| `chunkHash` | string (SHA-256 of the canonical JSON of `seats`) |

Seat: `applicantId` string, `centreId` string, `centreCode` string, `districtId` string, `shift` 1 | 2 | 3, `seatNo`
integer > 0.

| Consumer | Action | Idempotency |
|---|---|---|
| admit-cards | Inserts `seat_chunk` (version, chunk index, chunk count, hash) and the seats into `seat_proj`; then calls `tryStartRun` for the version. | Inbox; `seat_chunk` primary key `(allocationVersion, chunkIndex)` and `seat_proj` primary key `(allocationVersion, applicantId)`, both `ON CONFLICT DO NOTHING`; `tryStartRun` locks the run row and only acts on `WAITING_CHUNKS`. |

### allocation.finalised (v1)

- **Producer:** allocation, last event of `finalise()`. `aggregateId` = run id.
- **Stream:** `events:allocation`.

| Field | Type |
|---|---|
| `runId` | string (UUID) |
| `allocationVersion` | integer > 0 |
| `seatCount` | integer >= 0 |
| `outputHash` | string |

| Consumer | Action | Idempotency |
|---|---|---|
| admit-cards | Inserts `generation_run` (`expected = seatCount`, `outputHash`, status `WAITING_CHUNKS`, `issuedAt = occurredAt`); then `tryStartRun`. | Inbox; `generation_run` primary key `allocationVersion`, `ON CONFLICT DO NOTHING`. |

`tryStartRun` starts card generation only when all `chunkCount` chunks are present, the stored seat count equals `expected`,
and the seats re-hash (`seatsOutputHash`) to `outputHash`. If the hash or count differs the run stays `WAITING_CHUNKS` and an
`alert` error is logged. When it starts, it inserts a `PENDING` `admit_card` row per seat (unique
`(applicantId, allocationVersion, photoVersion)`, `ON CONFLICT DO NOTHING`), marks cards of lower allocation versions
`INVALIDATED`, and sets the run to `QUEUED`. Chunks and the finalised event may arrive in any order; whichever completes the
set triggers the start.

### admitcard.generated (v1)

- **Producer:** admit-cards worker, in `processCard`, only on the `PENDING` to `GENERATED` transition (so a retried job
  emits nothing twice). `aggregateId` = applicant id.
- **Stream:** `events:admitcards`.

| Field | Type |
|---|---|
| `applicantId` | string |
| `cardId` | string (UUID) |
| `allocationVersion` | integer > 0 |
| `photoVersion` | integer > 0 |
| `objectKey` | string (object-store key of the PDF) |

- **Consumers:** none in the current code.

### sheet.read (v1)

- **Producer:** scanning ingest worker, in `processSheet`, on the `RECEIVED` to `READ` transition. `aggregateId` = sheet id.
- **Stream:** `events:scanning`.

| Field | Type |
|---|---|
| `sheetId` | string |
| `candidateId` | string |
| `shift` | 1 | 2 | 3 |
| `responses` | string matching `^[ABCD-]{150}$` (one char per question, `-` = blank) |
| `imageKey` | string |
| `imageSha256` | string |

| Consumer | Action | Idempotency |
|---|---|---|
| scoring | Inserts `scoring.sheet_proj`; if a key-set recompute has finished (`latestDoneVersion`), enqueues a `score` job for this sheet and that version. | Inbox; `sheet_proj` primary key `sheetId` (and unique `candidateId`), `ON CONFLICT DO NOTHING`; job id `score:<sheetId>:<version>` dedupes the enqueue. |

### sheet.unreadable (v1)

- **Producer:** scanning ingest worker, on `RECEIVED` to `UNREADABLE` or `CORRUPT` (reason `corrupt`,
  `sheet_id_mismatch`, or the decoder's reason). `aggregateId` = sheet id.
- **Stream:** `events:scanning`.

| Field | Type |
|---|---|
| `sheetId` | string |
| `imageKey` | string |
| `reason` | string |

- **Consumers:** none in the current code.

### sheet.duplicate_detected (v1)

- **Producer:** scanning API, in `PUT /batches/{batchId}/sheets/{sheetId}` when a different image (different SHA-256) is
  uploaded for an already stored sheet; written in the same transaction as the upload observation. `aggregateId` = sheet id.
  Emitted once per rejected upload attempt (each attempt gets its own `eventId`).
- **Stream:** `events:scanning`.

| Field | Type |
|---|---|
| `sheetId` | string |
| `storedSha256` | string |
| `newSha256` | string |
| `hubId` | string |

- **Consumers:** none in the current code.

### key.published (v1)

- **Producer:** scoring API, in `POST /key-sets`, in the same transaction as the key-set rows and the `PLANNED` recompute
  run. `aggregateId` = key-set version (as a string).
- **Stream:** `events:scoring`.

| Field | Type |
|---|---|
| `keySetVersion` | integer > 0 |
| `kind` | `PROVISIONAL` | `REVISED` | `FINAL` |
| `reason` | string |

- **Consumers:** none in the current code. (A second `FINAL` key violates the unique index `key_set_one_final` and the
  request fails with 409, so at most one `key.published` with kind `FINAL` exists.)

### marks.recomputed (v1)

- **Producer:** scoring worker, in `processNormalise`, in the same transaction that stores the normalisation version, the
  normalised marks and sets the run `DONE`. `aggregateId` = recompute run id.
- **Stream:** `events:scoring`.

| Field | Type |
|---|---|
| `keySetVersion` | integer > 0 |
| `normalisationVersion` | integer > 0 |
| `candidateCount` | integer >= 0 |

- **Consumers:** none in the current code. Producer-side idempotency: `processNormalise` only acts on runs in status
  `NORMALISING` and the status change to `DONE` commits with the event; `normalisation_version.keySetVersion` is unique.

## 3. Queues (BullMQ)

All queues are created with `createQueue` (`packages/shared/src/queues.ts`) with these defaults:

- `attempts: 5`, backoff `exponential` starting at 1000 ms (delays about 1 s, 2 s, 4 s, 8 s between attempts).
- `removeOnComplete: { age: 86400 }` (completed jobs kept 24 h).
- `removeOnFail: false`: the queue's **failed set is its dead-letter store**. A job that exhausts its attempts, or throws
  `UnrecoverableError`, stays in the failed set and an `alert: true` error `job moved to failed (DLQ)` is logged.
- Job data carries `meta: { correlationId, causationId? }`, restored into the context when the worker runs the job.
- Job ids are written as `kind:a:b` in code and stored as `kind.a.b`: `toJobId` replaces every `:` with `.` because BullMQ
  forbids `:` in custom ids. Adding a job whose id already exists is a no-op, which is what makes re-enqueueing safe.
- Workers are created with `createWorker`; default `concurrency` is 1 unless the worker passes another value.

| Queue (`QUEUES`) | Name | Owning service | Worker name |
|---|---|---|---|
| `allocation` | `allocation` | allocation | `allocation-worker` |
| `admitCards` | `admit-cards` | admit-cards | `admitcard-worker` |
| `sheetIngest` | `sheet-ingest` | scanning | `ingest-worker` |
| `scoring` | `scoring` | scoring | `scoring-worker` |

The payments service has no BullMQ queue; its recovery is the timer-based reconciler below.

### allocation

- **Jobs:** `allocate` with data `{ runId }`, job id `allocate:<runId>` (stored `allocate.<runId>`), enqueued by
  `POST /runs`.
- **Concurrency:** 1 (not overridden).
- **Processing:** `processRun` is safe to re-run after a crash: a `FINALISED`, `VERIFIED` or `FAILED` run returns at once, a
  `WRITTEN` run goes straight to `finalise`, seat inserts are `ON CONFLICT DO NOTHING` (unique `(runId, applicantId)`), and
  the input hash is compared on resume (`input_changed_during_run` fails the run).
- **Reconciler:** none. A run left `QUEUED` because the enqueue after the insert failed is not re-enqueued by any process.
  Jobs held by a crashed worker are recovered by BullMQ's stalled-job check.
- **Fault checkpoint:** besides the start of each job, the fault switch is also checked after each 5,000-seat batch write.

### admit-cards

- **Jobs:** `card` with data `{ cardId }`, job id `card:<applicantId>:<allocationVersion>:<photoVersion>`
  (stored `card.<applicantId>.<allocationVersion>.<photoVersion>`).
- **Concurrency:** `WORKER_CONCURRENCY` environment variable, default 8. Worker options `lockDuration` 10 s and
  `stalledInterval` 5 s, so a job held by a crashed worker is picked up again within about 15 s.
- **Enqueue:** shortly (250 ms) after a consumer handler starts a run, and by the reconciler; `enqueuePending` adds every
  `PENDING` card of the version in batches of 1,000.
- **Reconciler:** every 10 s (`reconcileIntervalMs`), for each generation run in `QUEUED` it re-enqueues `PENDING` cards
  (same job ids) and, when none are left, sets the run `COMPLETE`.
- **Idempotency:** deterministic PDF and object key `<applicantId>/<allocationVersion>-<photoVersion>.pdf`; only the
  `PENDING` to `GENERATED` update emits `admitcard.generated`.

### sheet-ingest

- **Jobs:** `read` with data `{ sheetId, sha256 }`, job id `read:<sheetId>:<sha256>` (stored `read.<sheetId>.<sha256>`),
  enqueued by `PUT /batches/{batchId}/sheets/{sheetId}` after the upload commits.
- **Concurrency:** `WORKER_CONCURRENCY`, default 4.
- **Reconciler:** every 10 s, re-enqueues (same job id) up to 1,000 sheets still `RECEIVED` more than 60 s after
  `receivedAt`. Corrupt and unreadable images complete the job (status `CORRUPT` / `UNREADABLE`, event
  `sheet.unreadable`), so they never block the queue.
- **Idempotency:** `processSheet` returns unless the sheet is `RECEIVED`; the status update is conditional on `RECEIVED`.

### scoring

| Job name | Data | Job id |
|---|---|---|
| `plan` | `{ runId }` | `plan:<runId>` |
| `chunk` | `{ runId, chunkIndex }` | `chunk:<runId>:<chunkIndex>` |
| `normalise` | `{ runId }` | `normalise:<runId>` |
| `score` | `{ sheetId, version }` | `score:<sheetId>:<version>` |

(Stored with `.` instead of `:`.) An unknown job name throws.

- **Concurrency:** `WORKER_CONCURRENCY`, default 4. Chunk size `SCORING_CHUNK_SIZE`, default 1,000 sheets.
- **Flow:** `POST /key-sets` creates the run in `PLANNED` and enqueues `plan`; `plan` creates chunks for shifts whose key
  changed (copying scores for unchanged shifts) and enqueues `chunk` jobs, or `normalise` if none; the last finished chunk
  enqueues `normalise`; `normalise` scores late sheets, normalises and emits `marks.recomputed`. `score` jobs are enqueued by
  the `sheet.read` consumer for sheets read after a recompute finished.
- **Reconciler:** every 10 s, for each run in `PLANNED`, `RESCORING` or `NORMALISING`, re-enqueues `plan`, the `PENDING`
  chunks, or `normalise` respectively (same job ids).
- **Idempotency:** each step checks the run status first; score inserts are `ON CONFLICT DO NOTHING` on
  `(keySetVersion, sheetId)`; chunk completion and score inserts commit together.

### Payments reconciler (not a queue)

Every 5 s the payments service claims up to 100 intents in `PENDING` or `CALLBACK_RECEIVED` whose `updated_at` is older than
120 s (`FOR UPDATE SKIP LOCKED`, touching `updated_at`) and calls `settle`, which asks the gateway for the authoritative
status.

### Fault switch

`fault:<worker>:crashAfterN` is a Redis key set through `PUT /admin/faults/{worker}` (any service; ops role and
`FAULTS_ENABLED=true`) with body `{ "crashAfterN": <int >= 0 | null> }`; `null` deletes the key. `<worker>` is the worker
name above. Each worker process counts the jobs it starts while the key is set; when the count reaches N, the next job start
deletes the key (so only one process takes the fault) and calls `process.exit(137)` mid-job. The allocation worker also
checks after every seat batch. The recovery path is then BullMQ stalled-job handling plus attempts/backoff, and the
reconcilers where they exist.

## 4. Planned (not built)

Named in the design spec (`docs/superpowers/specs/2026-12-05-parikshahub-minimum-design.md`, section 6.1) but absent from
`catalog.ts`, so no schema exists and nothing emits or consumes them:

- `applicant.photo_updated` (registration). `applicant.registered` carries `photo.version`, but there is no endpoint that
  changes a photo, so the version is always 1.
- `admitcard.invalidated` (admit-cards). Cards of older allocation versions are set to status `INVALIDATED` in the
  `admit_card` table by `tryStartRun`, but no event announces it.

Department notification events and their verification (spec non-goals for this phase) are planned and not implemented.
