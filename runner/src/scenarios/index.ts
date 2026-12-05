import { openCtx, type Ctx } from '../ctx.js';
import { INVARIANTS } from '../invariants/index.js';
import { s01 } from './s01-payment-duplicate-callback.js';
import { s02 } from './s02-allocation.js';
import { s04 } from './s04-admit-card-crash.js';
import { s07 } from './s07-upload-resume-duplicate.js';
import { s10 } from './s10-revised-key.js';
import type { InvariantResult, Scenario } from './types.js';

export type { InvariantResult, Scenario } from './types.js';

export const SCENARIOS: ReadonlyMap<number, Scenario> = new Map([s01, s02, s04, s07, s10].map((s) => [s.id, s]));

/**
 * The order `scenario all` runs in: smallest default scale first. Scenarios share the live stack, and allocation and
 * admit cards cover everyone already on it, so running scenario 4 after scenario 2's 9 lakh would regenerate 9 lakh cards.
 */
export function allScenarioIds(): number[] {
  return [...SCENARIOS.values()].sort((a, b) => a.defaultScale - b.defaultScale || a.id - b.id).map((s) => s.id);
}

/** Clock and simulator faults are global: every scenario starts and ends with them cleared. */
async function resetWorld(ctx: Ctx): Promise<void> {
  await ctx.clock.reset();
  await ctx.sims.gateway.clearFaults();
}

export async function runScenario(id: number, { seed, scale }: { seed: number; scale?: number }): Promise<InvariantResult[]> {
  const scenario = SCENARIOS.get(id);
  if (!scenario) throw new Error(`unknown scenario ${id}; known: ${[...SCENARIOS.keys()].join(', ')}`);
  const { ctx, close } = await openCtx(id, { seed, scale: scale ?? scenario.defaultScale });
  try {
    await resetWorld(ctx);
    let runError: unknown;
    try {
      await scenario.run(ctx);
    } catch (err) {
      runError = err;
    } finally {
      await resetWorld(ctx);
    }
    const results: InvariantResult[] = [];
    if (runError) {
      results.push({ scenario: id, invariant: 'run', title: scenario.title, ok: false, details: [String(runError instanceof Error ? runError.message : runError)] });
    }
    for (const invId of scenario.invariants) {
      const inv = INVARIANTS.get(invId);
      if (!inv) {
        results.push({ scenario: id, invariant: invId, title: 'unknown invariant', ok: false, details: ['not implemented'] });
        continue;
      }
      const outcome = await inv.check(ctx).catch((err: unknown) => ({ ok: false, details: [`check failed: ${String(err)}`] }));
      results.push({ scenario: id, invariant: invId, title: inv.title, ...outcome });
    }
    return results;
  } finally {
    await close();
  }
}
