import { and, eq, inArray } from 'drizzle-orm';
import type { Queue } from 'bullmq';
import { logger, type Db } from '@ph/shared';
import { recomputeChunk, recomputeRun } from './db/schema.js';
import { enqueueChunks, enqueueNormalise, enqueuePlan } from './jobs.js';

/** Re-enqueues the next job of every unfinished run (same job ids, so nothing already queued is duplicated). */
export async function reconcileOnce(db: Db, queue: Queue): Promise<void> {
  const runs = await db.select().from(recomputeRun).where(inArray(recomputeRun.status, ['PLANNED', 'RESCORING', 'NORMALISING']));
  for (const run of runs) {
    if (run.status === 'PLANNED') await enqueuePlan(queue, run.runId);
    else if (run.status === 'NORMALISING') await enqueueNormalise(queue, run.runId);
    else {
      const pending = await db
        .select({ i: recomputeChunk.chunkIndex })
        .from(recomputeChunk)
        .where(and(eq(recomputeChunk.runId, run.runId), eq(recomputeChunk.status, 'PENDING')));
      await enqueueChunks(queue, run.runId, pending.map((p) => p.i));
    }
  }
}

export function startReconciler(db: Db, queue: Queue, intervalMs: number): { stop(): void } {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    reconcileOnce(db, queue)
      .catch((err) => logger.error({ err }, 'scoring reconciler failed'))
      .finally(() => (busy = false));
  }, intervalMs);
  return { stop: () => clearInterval(timer) };
}
