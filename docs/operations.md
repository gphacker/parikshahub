# ParikshaHub: operations

This document covers how ParikshaHub runs, what was measured, what breaks first at full scale, and how it would be watched. Deployment is **planned, not built**. The submission runs locally with Docker Compose, as the brief now allows.

## 1. Measured numbers

All numbers were measured on one 12-core developer laptop. The whole stack ran in Docker Compose, with one Postgres and one Redis.

| What | Result |
| --- | --- |
| Allocation algorithm alone: 900 000 applicants into 450 centres × 3 shifts | **3.3 s** (pure function, in memory) |
| Scenario 2 end to end at **940 004** applicants (seed 11) | **PASS**, 1 592 s wall in total: 1 290 s seeding and projection, 295 s for the FINALISE + VERIFY runs |
| Event projection (outbox → stream → consumer inbox) | about 730–1 400 events/s per consuming service |
| Admit cards, 1 `admitcard-worker` | **75 cards/s** (22 001-card run) |
| Admit cards, 4 `admitcard-worker`s | **148 cards/s** |
| Full `runner test` (every suite + scenarios 1, 4, 2, 7, 10 at test scale) on a fresh stack | about 4–6 min |

**Extrapolated release time for 9 lakh admit cards:**

| Workers | Time |
| --- | --- |
| 1 | about 3 h 20 min (900 000 / 75 per s) |
| 4 | about 100 min (900 000 / 148 per s) |

Throughput scales sub-linearly with workers. Every worker shares one Postgres (card status updates) and one S3 store (PDF writes). Rendering is not the bottleneck.

## 2. What breaks first

The order below is from the measurements.

1. **Event projection throughput.** Each consumer handles one event per transaction, so each event costs an inbox insert plus its effect, one at a time. At 9 lakh applicants this dominates (about 21 minutes to project registrations and fees).
   - *Fix:* consume `XREADGROUP` batches and write each batch in one transaction with multi-row inbox inserts.
2. **Shared Postgres for card generation.** Adding workers beyond about 4 barely helps.
   - *Fix:* batch the `GENERATED` updates (each worker reports every few hundred cards), and give admit-cards its own database instance in production.
3. **Single Redis.** Redis holds the streams, the BullMQ queues and the clock. It is a single point of failure, and its memory grows with stream length.
   - *Fix:* trim streams with `MAXLEN ~` once every consumer group has passed an entry. The outboxes in Postgres remain the replayable history. In production, use a managed Redis with a replica and AOF.
4. **Result lookups on publication day** (Strong level, not built). Expect a spike of every candidate at once.
   - *Plan:* a precomputed read model, served from a cache-friendly endpoint behind a CDN.

## 3. Monitoring and alerts

Every log line is JSON (pino) and carries `service`, `correlationId` and, where relevant, `eventId`, `jobId` or `runId`. One correlation ID follows a request through its events and jobs.

| Signal | Where it comes from | Alert when |
| --- | --- | --- |
| Dead-letter events | `XLEN events:dlq` | greater than 0 |
| Failed jobs (the DLQ for each queue) | BullMQ failed set for `allocation`, `admit-cards`, `sheet-ingest`, `scoring` | greater than 0 |
| `alert: true` log lines | `double_capture`, normalisation `FAILED` (e.g. `zero_sd`, `empty_shift`), DLQ parking | any |
| Stuck runs | `allocation.run` QUEUED or RUNNING, `admitcards.generation_run` not COMPLETE, `scoring.recompute_run` not DONE/FAILED, older than their expected duration | over threshold |
| Consumer lag | `XINFO GROUPS` pending count for each group | growing for 5 min |
| Outbox backlog | `count(*) WHERE published_at IS NULL` in each service's outbox | growing for 5 min |
| Payments stuck in PENDING | `payments.intent` PENDING older than 10 min (the reconciler should settle them in about 2) | any |

## 4. Deployment (planned)

- **Containers:** the same images, one per service and worker kind, on a managed container platform such as ECS or Kubernetes. Workers autoscale on queue depth.
- **Data stores:**
  - managed Postgres, one database per service in production, with the same role-per-service grants;
  - managed Redis with a replica;
  - real S3, with a private bucket for each kind of object.
- **Secrets:** the JWT, HMAC and QR keys come from a secret manager, not from the generated volume.
- **Locked down in production:**
  - `FAULTS_ENABLED=false`, which turns off the clock override and fault switches;
  - demo accounts disabled;
  - rate limiting on `/api/registration/auth/login` (already on at the edge: 10 a minute per address, burst 5); add OTP sign-in.
- **Edge:** the nginx edge becomes a load balancer plus CDN for the static UI.

## 5. Rough monthly cost (planned deployment, India region)

| Item | Rough monthly cost |
| --- | --- |
| Managed Postgres, 4 vCPU / 16 GB, with a replica | about US$ 450 |
| Managed Redis, 2 nodes, 6 GB | about US$ 200 |
| Containers: 6 APIs × 2 small tasks, plus workers (mostly idle, bursting to about 16 vCPU during card generation and rescoring) | about US$ 400 |
| S3: about 1 TB (photos, 9 lakh PDFs, 9 lakh sheet images), plus requests | about US$ 30 |
| Load balancer, CDN, logs, metrics | about US$ 150 |
| **Total** | **about US$ 1 200 per month**, falling to about a third outside exam windows if workers and replicas scale down |

These are order-of-magnitude list prices, not a quote.
