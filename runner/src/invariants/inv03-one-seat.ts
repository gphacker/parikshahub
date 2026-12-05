import type { Invariant } from './types.js';

const ELIGIBLE = 'p.registered AND p.fee_ok';

/** Invariant 3: in the active allocation every eligible applicant has exactly one seat, and nobody else has one. */
export const inv03OneSeat: Invariant = {
  id: 3,
  title: 'every eligible applicant exactly one seat',
  async check(ctx) {
    const [active] = (await ctx.db.query<{ run_id: string; output_hash: string }>(
      'SELECT a.run_id, r.output_hash FROM allocation.active_allocation a JOIN allocation.run r USING (run_id)',
    )).rows;
    if (!active) return { ok: false, details: ['no active allocation'] };
    const details: string[] = [];
    const count = async (q: string) => Number((await ctx.db.query<{ n: string }>(q, [active.run_id])).rows[0]!.n);

    const unseated = await count(
      `SELECT count(*) AS n FROM allocation.applicant_proj p WHERE ${ELIGIBLE}
       AND NOT EXISTS (SELECT 1 FROM allocation.seat s WHERE s.run_id = $1 AND s.applicant_id = p.applicant_id)`,
    );
    if (unseated) details.push(`${unseated} eligible applicant(s) without a seat`);
    const extra = await count(
      `SELECT count(*) AS n FROM allocation.seat s WHERE s.run_id = $1
       AND NOT EXISTS (SELECT 1 FROM allocation.applicant_proj p WHERE p.applicant_id = s.applicant_id AND ${ELIGIBLE})`,
    );
    if (extra) details.push(`${extra} seat(s) held by applicants who are not eligible`);
    const doubled = await count(`SELECT count(*) AS n FROM (SELECT applicant_id FROM allocation.seat WHERE run_id = $1 GROUP BY 1 HAVING count(*) > 1) d`);
    if (doubled) details.push(`${doubled} applicant(s) with more than one seat`);

    const [verify] = (await ctx.db.query<{ run_id: string; output_hash: string }>(
      `SELECT run_id, output_hash FROM allocation.run WHERE mode = 'VERIFY' AND status = 'VERIFIED' ORDER BY created_at DESC LIMIT 1`,
    )).rows;
    if (verify && verify.output_hash !== active.output_hash) details.push(`verify run ${verify.run_id} hash differs from the active run's`);

    const seats = await count('SELECT count(*) AS n FROM allocation.seat WHERE run_id = $1');
    return {
      ok: details.length === 0,
      details: details.length ? details : [`${seats} seats, one per eligible applicant${verify ? '; verify hash matches' : ''}`],
    };
  },
};
