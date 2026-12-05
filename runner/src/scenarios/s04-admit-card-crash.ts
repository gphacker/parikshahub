import type { Ctx } from '../ctx.js';
import type { Scenario } from './types.js';
import { seedAndAllocate } from './s02-allocation.js';

const WORKER = 'admitcard-worker';
const BASE_WAIT_MS = 30_000;
// one worker renders ~58 cards/s on a laptop; allow ~25 ms per card
const WAIT_MS_PER_CARD = 25;

/** Waits until the active allocation's admit cards are all generated; returns its version. */
export async function waitForAdmitCards(ctx: Ctx): Promise<number> {
  // The allocation covers every eligible applicant in the database, not only this run's: size the wait by its seats.
  const [active] = (
    await ctx.db.query<{ allocation_version: number; seats: string }>(
      'SELECT a.allocation_version, (SELECT count(*) FROM allocation.seat s WHERE s.run_id = a.run_id) AS seats FROM allocation.active_allocation a',
    )
  ).rows;
  if (!active) throw new Error('no active allocation');
  const version = active.allocation_version;
  await ctx.waitFor(
    `admit-card run ${version} COMPLETE`,
    async () => {
      const [run] = (await ctx.db.query<{ status: string }>('SELECT status FROM admitcards.generation_run WHERE allocation_version = $1', [version])).rows;
      return run?.status === 'COMPLETE' ? true : undefined;
    },
    BASE_WAIT_MS + Number(active.seats) * WAIT_MS_PER_CARD,
  );
  return version;
}

/** Scenario 4: an admit-card worker dies halfway through bulk generation; every card must still be produced once. */
export const s04: Scenario = {
  id: 4,
  title: 'admit cards: worker crash mid-generation',
  defaultScale: 20_000,
  invariants: [2, 3, '4a'],
  async run(ctx) {
    await ctx.faults.crashAfter(WORKER, Math.floor(ctx.scale / 2));
    try {
      await seedAndAllocate(ctx, ctx.scale);
      await waitForAdmitCards(ctx);
      if (await ctx.faults.armed(WORKER)) throw new Error(`fault on ${WORKER} never fired: no worker crashed`);
    } finally {
      await ctx.faults.crashAfter(WORKER, null);
    }
  },
};
