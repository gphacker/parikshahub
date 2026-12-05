import { and, eq, inArray, sql } from 'drizzle-orm';
import { enqueueEvent, logger, makeEnvelope, STREAMS, type FeePaid } from '@ph/shared';
import { alarm, capture, feeAccount, FEE_PAISE, intent, outbox } from './db/schema.js';
import type { Deps } from './deps.js';

const OPEN = ['PENDING', 'CALLBACK_RECEIVED'] as const;
/** EXPIRED stays settleable: a gateway can still capture an order we gave up on, and that money must be accounted for. */
const SETTLEABLE = [...OPEN, 'EXPIRED'] as const;

/**
 * Settles an intent using the gateway's status query, which is authoritative over callbacks.
 * Safe to run concurrently and repeatedly: the capture primary key admits one fee per applicant.
 */
export async function settle({ db, clock, gateway }: Deps, intentId: string): Promise<void> {
  const [current] = await db.select().from(intent).where(eq(intent.intentId, intentId));
  if (!current || !SETTLEABLE.includes(current.status as (typeof SETTLEABLE)[number])) return;
  const answer = await gateway.status(intentId);
  const now = clock.now();

  if (answer.status === 'FAILED' || answer.status === 'NOT_FOUND') {
    await db.update(intent).set({ status: 'EXPIRED', updatedAt: now }).where(and(eq(intent.intentId, intentId), inArray(intent.status, [...OPEN])));
    return;
  }
  if (answer.status !== 'SUCCESS') return;

  await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(capture)
      .values({ applicantId: current.applicantId, intentId, gatewayTxnId: answer.gatewayTxnId ?? `unknown:${intentId}`, capturedAt: now })
      .onConflictDoNothing()
      .returning();
    if (inserted.length === 1) {
      await tx.update(intent).set({ status: 'PAID', updatedAt: now }).where(eq(intent.intentId, intentId));
      await tx
        .insert(feeAccount)
        .values({ applicantId: current.applicantId, status: 'PAID', updatedAt: now })
        .onConflictDoUpdate({ target: feeAccount.applicantId, set: { status: 'PAID', updatedAt: now } });
      const payload: FeePaid = { applicantId: current.applicantId, intentId, amountPaise: FEE_PAISE, paidAt: now.toISOString() };
      await enqueueEvent(tx, outbox, STREAMS.payments, makeEnvelope('fee.paid', 1, current.applicantId, payload, clock));
      return;
    }
    const [existing] = await tx.select().from(capture).where(eq(capture.applicantId, current.applicantId));
    if (existing && existing.intentId !== intentId) {
      // The gateway took money twice for one applicant. Never a second fee: flag it for a refund (once per intent).
      const [raised] = (await tx.execute(sql`SELECT 1 FROM payments.alarm WHERE kind = 'double_capture' AND detail->>'intentId' = ${intentId} LIMIT 1`)).rows;
      if (raised) return;
      await tx.insert(alarm).values({ kind: 'double_capture', detail: { applicantId: current.applicantId, intentId, keptIntentId: existing.intentId }, createdAt: now });
      await tx.update(intent).set({ status: 'EXPIRED', updatedAt: now }).where(eq(intent.intentId, intentId));
      logger.error({ alert: true, applicantId: current.applicantId, intentId }, 'double capture detected; refund required');
    }
  });
}
