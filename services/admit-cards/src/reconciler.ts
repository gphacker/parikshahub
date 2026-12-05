import { eq, and, sql } from 'drizzle-orm';
import type { Queue } from 'bullmq';
import { logger, retryFailed, type Db } from '@ph/shared';
import { generationRun } from './db/schema.js';
import { enqueuePending } from './runs.js';

/** Keeps QUEUED runs moving: re-enqueues PENDING cards (same job ids) and closes runs with none left. */
export async function reconcileOnce(db: Db, queue: Queue): Promise<void> {
  const queued = await db.select().from(generationRun).where(eq(generationRun.status, 'QUEUED'));
  if (queued.length) await retryFailed(queue);
  for (const run of queued) {
    const enqueued = await enqueuePending(db, queue, run.allocationVersion);
    if (enqueued === 0) {
      await db
        .update(generationRun)
        .set({ status: 'COMPLETE' })
        .where(and(eq(generationRun.allocationVersion, run.allocationVersion), eq(generationRun.status, 'QUEUED'), sql`NOT EXISTS (
          SELECT 1 FROM admitcards.admit_card WHERE allocation_version = ${run.allocationVersion} AND status = 'PENDING')`));
      logger.info({ allocationVersion: run.allocationVersion }, 'admit-card run complete');
    }
  }
}

export function startReconciler(db: Db, queue: Queue, intervalMs: number): { stop(): void } {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    reconcileOnce(db, queue)
      .catch((err) => logger.error({ err }, 'admit-card reconciler failed'))
      .finally(() => (busy = false));
  }, intervalMs);
  return { stop: () => clearInterval(timer) };
}
