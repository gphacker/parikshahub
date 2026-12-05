import { and, eq, lt } from 'drizzle-orm';
import type { Queue } from 'bullmq';
import { logger, retryFailed, type Clock, type Db } from '@ph/shared';
import { sheet } from './db/schema.js';
import { enqueueRead } from './jobs.js';

export const STUCK_AFTER_MS = 60_000;
const BATCH = 1000;

/** Sheets still RECEIVED a minute after upload had their read job lost: enqueue it again (same job id). */
export async function reconcileOnce(db: Db, clock: Clock, queue: Queue): Promise<number> {
  const before = new Date(clock.now().getTime() - STUCK_AFTER_MS).toISOString();
  const stuck = await db
    .select({ sheetId: sheet.sheetId, sha256: sheet.sha256 })
    .from(sheet)
    .where(and(eq(sheet.status, 'RECEIVED'), lt(sheet.receivedAt, before)))
    .orderBy(sheet.receivedAt)
    .limit(BATCH);
  if (stuck.length) await retryFailed(queue);
  for (const s of stuck) await enqueueRead(queue, s.sheetId, s.sha256);
  if (stuck.length) logger.warn({ count: stuck.length }, 're-enqueued stuck sheets');
  return stuck.length;
}

export function startReconciler(db: Db, clock: Clock, queue: Queue, intervalMs: number): { stop(): void } {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    reconcileOnce(db, clock, queue)
      .catch((err) => logger.error({ err }, 'scanning reconciler failed'))
      .finally(() => (busy = false));
  }, intervalMs);
  return { stop: () => clearInterval(timer) };
}
