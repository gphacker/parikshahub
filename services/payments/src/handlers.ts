import { enqueueEvent, makeEnvelope, STREAMS, type ApplicantRegistered, type Clock, type EventHandler } from '@ph/shared';
import { feeAccount, outbox } from './db/schema.js';

export function handlers(clock: Clock): Record<string, EventHandler> {
  return {
    'applicant.registered': async (payload: ApplicantRegistered, _env, tx) => {
      const now = clock.now();
      const inserted = await tx
        .insert(feeAccount)
        .values({ applicantId: payload.applicantId, status: payload.waiverEligible ? 'WAIVED' : 'UNPAID', updatedAt: now })
        .onConflictDoNothing()
        .returning();
      if (inserted.length === 1 && payload.waiverEligible) {
        await enqueueEvent(tx, outbox, STREAMS.payments, makeEnvelope('fee.waived', 1, payload.applicantId, { applicantId: payload.applicantId, waivedAt: now.toISOString() }, clock));
      }
    },
  };
}
