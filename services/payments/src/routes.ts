import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Express } from 'express';
import { z } from 'zod';
import { enqueueEvents, guard, HttpError, logger, makeEnvelope, newId, readSecret, STREAMS } from '@ph/shared';
import { feeAccount, FEE_PAISE, intent, outbox, rawCallback } from './db/schema.js';
import type { Deps } from './deps.js';
import { settle } from './settle.js';

const callbackBody = z.object({
  orderId: z.string().min(1),
  gatewayTxnId: z.string().min(1),
  status: z.enum(['SUCCESS', 'FAILED']),
  amountPaise: z.number().int(),
});

function validSignature(raw: Buffer | undefined, signature: string | undefined, key: string): boolean {
  if (!raw || !signature || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const expected = createHmac('sha256', key).update(raw).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

export function registerRoutes(app: Express, deps: Deps) {
  const { db, clock } = deps;
  const gatewayKey = readSecret('gateway');

  app.post('/applicants/:applicantId/intents', guard.ownCandidate('applicantId'), async (req, res) => {
    const applicantId = String(req.params.applicantId);
    const [account] = await db.select().from(feeAccount).where(eq(feeAccount.applicantId, applicantId));
    if (!account) throw new HttpError(404, 'not_registered');
    if (account.status === 'PAID') throw new HttpError(409, 'already_paid');
    if (account.status === 'WAIVED') throw new HttpError(409, 'waived');

    const open = async () =>
      (await db.select().from(intent).where(and(eq(intent.applicantId, applicantId), inArray(intent.status, ['PENDING', 'CALLBACK_RECEIVED']))))[0];
    let current = await open();
    let created = false;
    if (!current) {
      const now = clock.now();
      const [row] = await db
        .insert(intent)
        .values({ intentId: newId(), applicantId, status: 'PENDING', amountPaise: FEE_PAISE, createdAt: now, updatedAt: now })
        .onConflictDoNothing()
        .returning();
      created = Boolean(row);
      current = row ?? (await open());
    }
    if (!current) throw new HttpError(409, 'retry');
    // The gateway order id IS the intent id, so a retry can never open a second order.
    const outcome = await deps.gateway.createOrder(current.intentId, FEE_PAISE);
    const status = outcome === 'timeout' ? 202 : created ? 201 : 200;
    res.status(status).json({ intentId: current.intentId, status: current.status });
  });

  app.post('/gateway/callback', guard.public, async (req, res) => {
    if (!validSignature(req.rawBody, req.header('x-gateway-signature'), gatewayKey)) throw new HttpError(401, 'bad_signature');
    const body = callbackBody.parse(req.body);
    const now = clock.now();
    await db
      .insert(rawCallback)
      .values({ orderId: body.orderId, gatewayTxnId: body.gatewayTxnId, bodySha256: createHash('sha256').update(req.rawBody!).digest('hex'), receivedAt: now })
      .onConflictDoNothing();
    if (body.status === 'SUCCESS' && z.string().uuid().safeParse(body.orderId).success) {
      await db
        .update(intent)
        .set({ status: 'CALLBACK_RECEIVED', updatedAt: now })
        .where(and(eq(intent.intentId, body.orderId), eq(intent.status, 'PENDING')));
      // Confirm with the status query now; if that fails the reconciler settles it later.
      await settle(deps, body.orderId).catch((err) => logger.warn({ err, orderId: body.orderId }, 'settle after callback failed'));
    }
    res.json({ received: true });
  });

  app.get('/applicants/:applicantId/fee', guard.ownCandidate('applicantId'), async (req, res) => {
    const applicantId = String(req.params.applicantId);
    const [account] = await db.select().from(feeAccount).where(eq(feeAccount.applicantId, applicantId));
    if (!account) throw new HttpError(404, 'not_registered');
    const [paid] = await db.execute<{ intent_id: string; captured_at: Date }>(
      sql`SELECT intent_id, captured_at FROM payments.capture WHERE applicant_id = ${applicantId}`,
    ).then((r) => r.rows);
    res.json({ status: account.status, ...(paid ? { intentId: paid.intent_id, paidAt: new Date(paid.captured_at).toISOString() } : {}) });
  });

  /** Demo / scenario seeding only (behind the faults guard): waives fees through the normal event path. */
  app.post('/admin/fees/bulk-waive', guard.faults, async (req, res) => {
    const { applicantIds } = z.object({ applicantIds: z.array(z.string()).min(1).max(5000) }).parse(req.body);
    const now = clock.now();
    const waived = await db.transaction(async (tx) => {
      const rows = await tx
        .insert(feeAccount)
        .values(applicantIds.map((applicantId) => ({ applicantId, status: 'WAIVED' as const, updatedAt: now })))
        .onConflictDoUpdate({ target: feeAccount.applicantId, set: { status: 'WAIVED', updatedAt: now }, setWhere: sql`payments.fee_account.status = 'UNPAID'` })
        .returning();
      await enqueueEvents(
        tx,
        outbox,
        rows.map((r) => ({ stream: STREAMS.payments, envelope: makeEnvelope('fee.waived', 1, r.applicantId, { applicantId: r.applicantId, waivedAt: now.toISOString() }, clock) })),
      );
      return rows.length;
    });
    res.json({ waived });
  });
}
