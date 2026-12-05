import { expectStatus } from '../client.js';
import type { Invariant } from './types.js';

const SAMPLE = 5;

/** Invariant 1: an applicant is charged at most once, and money taken always matches what we recorded. */
export const inv01Fees: Invariant = {
  id: 1,
  title: 'fee charged at most once per applicant',
  async check(ctx) {
    const details: string[] = [];
    const multi = await ctx.db.query<{ applicant_id: string; n: string }>(
      `SELECT applicant_id, count(*) AS n FROM payments.capture GROUP BY applicant_id HAVING count(*) > 1 LIMIT ${SAMPLE}`,
    );
    for (const r of multi.rows) details.push(`applicant ${r.applicant_id} has ${r.n} captures`);

    const paidEvents = await ctx.db.query<{ applicant_id: string; n: string }>(
      `SELECT envelope->'payload'->>'applicantId' AS applicant_id, count(*) AS n FROM payments.outbox
       WHERE envelope->>'type' = 'fee.paid' GROUP BY 1 HAVING count(*) > 1 LIMIT ${SAMPLE}`,
    );
    for (const r of paidEvents.rows) details.push(`applicant ${r.applicant_id} has ${r.n} fee.paid events`);

    const alarms = await ctx.db.query<{ n: string }>(`SELECT count(*) AS n FROM payments.alarm WHERE kind = 'double_capture'`);
    if (Number(alarms.rows[0]!.n) > 0) details.push(`${alarms.rows[0]!.n} double_capture alarm(s)`);

    const orders = expectStatus(
      await ctx.sims.gateway.request<Array<{ captureCount: number }>>('GET', '/admin/orders'),
      [200],
      'gateway orders',
    ).body;
    const gatewayCaptures = orders.reduce((sum, o) => sum + o.captureCount, 0);
    const captures = Number((await ctx.db.query<{ n: string }>('SELECT count(*) AS n FROM payments.capture')).rows[0]!.n);
    if (gatewayCaptures !== captures) details.push(`gateway captured ${gatewayCaptures} time(s) but payments recorded ${captures}`);

    return { ok: details.length === 0, details: details.length ? details : [`${captures} capture(s), all single and accounted for`] };
  },
};
