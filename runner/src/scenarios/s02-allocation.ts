import { expectStatus } from '../client.js';
import type { Ctx } from '../ctx.js';
import { seedApplicants, type SeedOptions } from '../seed.js';
import type { Scenario } from './types.js';

const BULK_CHUNK = 5000;
const CAPACITY_HEADROOM = 1.25;
const MIN_CAPACITY_FACTOR = 0.05;
const MAX_CAPACITY_FACTOR = 10;
const BASE_WAIT_MS = 120_000;
const WAIT_MS_PER_APPLICANT = 2;

const ELIGIBLE_SQL = 'SELECT count(*) AS n FROM allocation.applicant_proj WHERE registered AND fee_ok';

async function eligibleCount(ctx: Ctx): Promise<number> {
  return Number((await ctx.db.query<{ n: string }>(ELIGIBLE_SQL)).rows[0]!.n);
}

/** Centre capacity multiplier: 1.25x the eligible applicants, clamped. The floor keeps small scenario runs roomy. */
export function capacityFactor(eligible: number, baseCapacity: number, minFactor = MIN_CAPACITY_FACTOR): number {
  return Math.min(MAX_CAPACITY_FACTOR, Math.max(minFactor, (eligible * CAPACITY_HEADROOM) / baseCapacity));
}

export interface SizingOptions {
  /** Lower clamp on the capacity factor; the demo lifts it so seats spread across all three shifts. */
  minCapacityFactor?: number;
}

/** Sizes the demo centres so every eligible applicant fits with headroom (the database may hold earlier runs' applicants). */
async function sizeCentres(ctx: Ctx, eligible: number, { minCapacityFactor }: SizingOptions): Promise<number> {
  const put = (capacityFactor: number) =>
    ctx.api.allocation.request<{ totalCapacity: number }>('PUT', '/admin/centres', { capacityFactor }).then((r) => expectStatus(r, [200], 'size centres').body);
  const base = await put(1);
  const factor = capacityFactor(eligible, base.totalCapacity, minCapacityFactor);
  return factor === 1 ? base.totalCapacity : (await put(factor)).totalCapacity;
}

async function runToEnd(ctx: Ctx, mode: 'FINALISE' | 'VERIFY', timeoutMs: number) {
  const { runId } = expectStatus(await ctx.api.allocation.request<{ runId: string }>('POST', '/runs', { mode }), [202], `start ${mode} run`).body;
  const run = await ctx.waitFor(
    `${mode} run ${runId}`,
    async () => {
      const r = (await ctx.api.allocation.request<{ status: string; reasons: string[] }>('GET', `/runs/${runId}`)).body;
      return ['FINALISED', 'VERIFIED', 'FAILED'].includes(r.status) ? r : undefined;
    },
    timeoutMs,
  );
  if (run.status === 'FAILED') throw new Error(`${mode} run ${runId} failed: ${run.reasons.slice(0, 5).join(', ')}`);
  return runId;
}

/** Registers n applicants, clears their fees, sizes centres and runs FINALISE then VERIFY. Shared by later scenarios. */
export async function seedAndAllocate(ctx: Ctx, n: number, seedOpts: SeedOptions = {}, sizing: SizingOptions = {}): Promise<{ ids: string[]; finalRun: string; verifyRun: string }> {
  const waitMs = BASE_WAIT_MS + n * WAIT_MS_PER_APPLICANT;
  const started = Date.now();
  const before = await eligibleCount(ctx);

  const ids = await seedApplicants(ctx, n, seedOpts);
  for (let i = 0; i < ids.length; i += BULK_CHUNK) {
    const res = await ctx.api.payments.request('POST', '/admin/fees/bulk-waive', { applicantIds: ids.slice(i, i + BULK_CHUNK) }, { timeoutMs: 120_000 });
    expectStatus(res, [200], 'bulk waive');
  }
  const target = before + n;
  await ctx.waitFor('all applicants eligible for allocation', async () => ((await eligibleCount(ctx)) >= target ? true : undefined), waitMs);
  const seeded = Date.now();
  const totalCapacity = await sizeCentres(ctx, target, sizing);

  const finalRun = await runToEnd(ctx, 'FINALISE', waitMs);
  const verifyRun = await runToEnd(ctx, 'VERIFY', waitMs);
  ctx.log.info(
    { applicants: target, totalCapacity, finalRun, verifyRun, seedMs: seeded - started, allocateMs: Date.now() - seeded, totalMs: Date.now() - started },
    'seed and allocate timings',
  );
  return { ids, finalRun, verifyRun };
}

/** Scenario 2: register the cohort, clear fees, allocate seats, then prove the allocation reproduces. */
export const s02: Scenario = {
  id: 2,
  title: 'allocation: full cohort, finalise and verify',
  defaultScale: 900_000,
  invariants: [2, 3],
  async run(ctx) {
    await seedAndAllocate(ctx, ctx.scale);
  },
};
