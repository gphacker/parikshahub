import type { Invariant } from './types.js';

const SAMPLE = 5;

/** Invariant 2: no centre-shift ever holds more candidates than it has seats, in any run. */
export const inv02Capacity: Invariant = {
  id: 2,
  title: 'no centre-shift over capacity',
  async check(ctx) {
    const over = await ctx.db.query<{ run_id: string; centre_id: string; shift: number; n: string; cap: number }>(
      `SELECT run_id, centre_id, shift, count(*) AS n, max(capacity) AS cap FROM allocation.seat
       GROUP BY run_id, centre_id, shift HAVING count(*) > max(capacity) LIMIT ${SAMPLE}`,
    );
    const details = over.rows.map((r) => `run ${r.run_id} centre ${r.centre_id} shift ${r.shift}: ${r.n} seats for capacity ${r.cap}`);
    const [{ n }] = (await ctx.db.query<{ n: string }>('SELECT count(DISTINCT (run_id, centre_id, shift)) AS n FROM allocation.seat')).rows as [{ n: string }];
    return { ok: details.length === 0, details: details.length ? details : [`${n} centre-shift(s) checked, none over capacity`] };
  },
};
