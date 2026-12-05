import { sql } from 'drizzle-orm';
import { logger } from '@ph/shared';
import type { Deps } from './deps.js';
import { settle } from './settle.js';

export const STALE_AFTER_MS = 120_000;

/** Claims stale open intents (skip-locked, so replicas share the work) and settles them by status query. */
export async function reconcileOnce(deps: Deps): Promise<number> {
  const now = deps.clock.now();
  const staleBefore = new Date(now.getTime() - STALE_AFTER_MS);
  const claimed = await deps.db.execute<{ intent_id: string }>(sql`
    UPDATE payments.intent SET updated_at = ${now}
    WHERE intent_id IN (
      SELECT intent_id FROM payments.intent
      WHERE status IN ('PENDING', 'CALLBACK_RECEIVED') AND updated_at < ${staleBefore}
      ORDER BY updated_at LIMIT 100 FOR UPDATE SKIP LOCKED)
    RETURNING intent_id`);
  for (const row of claimed.rows) {
    try {
      await settle(deps, row.intent_id);
    } catch (err) {
      logger.warn({ err, intentId: row.intent_id }, 'reconcile settle failed; will retry');
    }
  }
  return claimed.rows.length;
}

export function startReconciler(deps: Deps, intervalMs: number): { stop(): void } {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    reconcileOnce(deps)
      .catch((err) => logger.error({ err }, 'reconciler failed'))
      .finally(() => (busy = false));
  }, intervalMs);
  return { stop: () => clearInterval(timer) };
}
