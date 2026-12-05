import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { beforeJob, createWorker, logger, QUEUES, redisConnection, type Clock, type Db } from '@ph/shared';
import { allocate } from './algorithm/allocate.js';
import { inputHash } from './algorithm/hash.js';
import type { ApplicantIn, CentreShiftIn } from './algorithm/types.js';
import { centreShift, districtNearest, run, seat } from './db/schema.js';
import { finalise } from './finalise.js';

export const WORKER_NAME = 'allocation-worker';
export const SEAT_BATCH = 5000;
const MAX_STORED_REASONS = 100;

export interface WorkerDeps {
  db: Db;
  clock: Clock;
}

/** A run whose job used all its retries ends FAILED with a reason instead of staying RUNNING forever. */
export async function failRunOnExhausted(db: Db, job: { data: { runId?: string } }, err: Error): Promise<void> {
  const runId = job.data?.runId;
  if (!runId) return;
  const reason = `job_failed_after_retries: ${err.message}`.slice(0, 500);
  const failed = await db
    .update(run)
    .set({ status: 'FAILED', reasons: [reason] })
    .where(and(eq(run.runId, runId), inArray(run.status, ['QUEUED', 'RUNNING', 'WRITTEN'])))
    .returning({ runId: run.runId });
  if (failed.length) logger.error({ alert: true, runId, reason }, 'allocation run failed after retries');
}

export interface ProcessOptions {
  seatBatchSize?: number;
  /** Called after every seat batch: the fault switch can kill the worker here, mid-write. */
  checkpoint?: () => Promise<void>;
}

async function snapshot(db: Db) {
  const applicants = (
    await db.execute<{ applicant_id: string; applied_at: string; prefs: string[]; needs_ground_floor: boolean; needs_scribe: boolean }>(sql`
      SELECT applicant_id, applied_at, prefs, needs_ground_floor, needs_scribe FROM allocation.applicant_proj
      WHERE registered AND fee_ok AND applied_at IS NOT NULL AND cardinality(prefs) = 3`)
  ).rows.map(
    (r): ApplicantIn => ({
      applicantId: r.applicant_id,
      appliedAt: new Date(r.applied_at).toISOString(),
      prefs: r.prefs as [string, string, string],
      needsGroundFloor: r.needs_ground_floor,
      needsScribe: r.needs_scribe,
    }),
  );
  const centres: CentreShiftIn[] = (await db.select().from(centreShift)).map((c) => ({ ...c, shift: c.shift as 1 | 2 | 3 }));
  const nearest = Object.fromEntries((await db.select().from(districtNearest)).map((d) => [d.districtId, d.nearest]));
  return { applicants, centres, nearest };
}

function storedReasons(reasons: string[]): string[] {
  return reasons.length <= MAX_STORED_REASONS ? reasons : [...reasons.slice(0, MAX_STORED_REASONS), `...and ${reasons.length - MAX_STORED_REASONS} more`];
}

/** One allocation run, safe to re-run after a crash at any point: seat inserts are idempotent per run. */
export async function processRun(deps: WorkerDeps, runId: string, opts: ProcessOptions = {}): Promise<void> {
  const { db } = deps;
  const [r] = await db.select().from(run).where(eq(run.runId, runId));
  if (!r) throw new Error(`run ${runId} not found`);
  if (r.status === 'FINALISED' || r.status === 'VERIFIED' || r.status === 'FAILED') return;
  if (r.status === 'WRITTEN') return finalise(deps, runId);

  await db.update(run).set({ status: 'RUNNING' }).where(eq(run.runId, runId));
  const { applicants, centres, nearest } = await snapshot(db);
  const inHash = inputHash(applicants, centres);
  if (r.inputHash && r.inputHash !== inHash) {
    await db.update(run).set({ status: 'FAILED', reasons: ['input_changed_during_run'] }).where(eq(run.runId, runId));
    return;
  }
  const result = allocate(applicants, centres, nearest);
  if (!result.ok) {
    logger.warn({ runId, reasons: result.reasons.length }, 'allocation run failed');
    await db.update(run).set({ status: 'FAILED', inputHash: inHash, applicantCount: applicants.length, reasons: storedReasons(result.reasons) }).where(eq(run.runId, runId));
    return;
  }
  await db.update(run).set({ inputHash: inHash, outputHash: result.outputHash, applicantCount: applicants.length }).where(eq(run.runId, runId));
  if (r.mode === 'VERIFY') {
    // A verify run proves reproducibility: same input, same hash. It does not store a second copy of the seats.
    await db.update(run).set({ status: 'VERIFIED' }).where(eq(run.runId, runId));
    return;
  }

  const byKey = new Map(centres.map((c) => [`${c.centreId}/${c.shift}`, c]));
  const needs = new Map(applicants.map((a) => [a.applicantId, a]));
  const batch = opts.seatBatchSize ?? SEAT_BATCH;
  for (let i = 0; i < result.seats.length; i += batch) {
    const rows = result.seats.slice(i, i + batch).map((s) => {
      const c = byKey.get(`${s.centreId}/${s.shift}`)!;
      const a = needs.get(s.applicantId)!;
      return {
        runId,
        applicantId: s.applicantId,
        centreId: s.centreId,
        centreCode: s.centreCode,
        districtId: s.districtId,
        shift: s.shift,
        seatNo: s.seatNo,
        capacity: c.capacity,
        groundFloorCapacity: c.groundFloorCapacity,
        scribeCapacity: c.scribeCapacity,
        needsGroundFloor: a.needsGroundFloor || a.needsScribe,
        needsScribe: a.needsScribe,
        viaFallback: s.viaFallbackDistrict,
      };
    });
    await db.insert(seat).values(rows).onConflictDoNothing();
    await opts.checkpoint?.();
  }
  const [{ n }] = (await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM allocation.seat WHERE run_id = ${runId}`)).rows as [{ n: string }];
  if (Number(n) !== applicants.length) throw new Error(`run ${runId}: ${n} seats written for ${applicants.length} applicants`);
  await db.update(run).set({ status: 'WRITTEN' }).where(eq(run.runId, runId));
  await finalise(deps, runId);
}

export function startWorker(deps: WorkerDeps & { redis: Redis }, opts: { seatBatchSize?: number; exit?: (code: number) => unknown } = {}) {
  const connection = redisConnection();
  const checkpoint = () => beforeJob(deps.redis, WORKER_NAME, opts.exit);
  const worker = createWorker(QUEUES.allocation, (job) => processRun(deps, job.data.runId as string, { seatBatchSize: opts.seatBatchSize, checkpoint }), {
    workerName: WORKER_NAME,
    connection,
    redis: deps.redis,
    exit: opts.exit,
    onExhausted: (job, err) => failRunOnExhausted(deps.db, job, err),
  });
  return {
    async stop() {
      await worker.close();
      connection.disconnect();
    },
  };
}
