import { expectStatus } from '../client.js';
import type { Ctx } from '../ctx.js';
import type { Scenario } from './types.js';

const BREAK_AFTER = 700;
const BASE_WAIT_MS = 60_000;
const WAIT_MS_PER_SHEET = 40;

interface HubRun {
  state: 'RUNNING' | 'BROKEN' | 'DONE';
  uploaded: number;
  skipped: number;
  failureCount: number;
  failures: Array<{ sheetId: string; status: number; error?: string }>;
}

async function startRun(ctx: Ctx, body: object): Promise<string> {
  return expectStatus(await ctx.sims.hub.request<{ runId: string }>('POST', '/admin/runs', body), [201], 'start hub run').body.runId;
}

async function settle(ctx: Ctx, runId: string, label: string, timeoutMs: number): Promise<HubRun> {
  return ctx.waitFor(
    label,
    async () => {
      const run = (await ctx.sims.hub.request<HubRun>('GET', `/admin/runs/${runId}`)).body;
      return run.state === 'RUNNING' ? undefined : run;
    },
    timeoutMs,
  );
}

/** Scenario 7: a hub's link drops mid-batch and it resumes; another hub then re-sends the whole batch twice. */
export const s07: Scenario = {
  id: 7,
  title: 'scanning: upload resume and duplicate batches',
  defaultScale: 2000,
  invariants: [4],
  async run(ctx) {
    const n = ctx.scale;
    const waitMs = BASE_WAIT_MS + n * WAIT_MS_PER_SHEET;
    // Unique per run, so a re-run with the same seed exercises fresh uploads rather than all-duplicates.
    const stamp = `${ctx.seed}-${Date.now().toString(36)}`;
    const batchId = `B-${stamp}`;
    const sheets = Array.from({ length: n }, (_, i) => ({ candidateId: `X${stamp}-${i + 1}`, shift: (i % 3) + 1 }));
    const spec = { batchId, seed: ctx.seed, sheets, correctRate: 0.7 };

    const h1 = await startRun(ctx, { ...spec, hubId: 'HUB01', faults: { breakAfterN: Math.min(BREAK_AFTER, n - 1) } });
    const broken = await settle(ctx, h1, 'hub 1 link drop', waitMs);
    if (broken.state !== 'BROKEN') throw new Error(`hub 1 expected BROKEN, got ${broken.state}`);

    expectStatus(await ctx.sims.hub.request('POST', `/admin/runs/${h1}/resume`), [202], 'resume hub 1');
    const resumed = await settle(ctx, h1, 'hub 1 resume', waitMs);
    if (resumed.state !== 'DONE' || resumed.uploaded + resumed.skipped !== n || resumed.failureCount) {
      throw new Error(`hub 1 resume ended ${resumed.state}: uploaded ${resumed.uploaded} + skipped ${resumed.skipped} of ${n}, failures ${JSON.stringify(resumed.failures.slice(0, 3))}`);
    }

    for (let pass = 1; pass <= 2; pass++) {
      const h2 = await settle(ctx, await startRun(ctx, { ...spec, hubId: 'HUB02' }), `hub 2 re-send ${pass}`, waitMs);
      if (h2.state !== 'DONE' || h2.uploaded !== 0 || h2.skipped !== n) {
        throw new Error(`hub 2 re-send ${pass}: expected all ${n} recognised as duplicates, got uploaded ${h2.uploaded}, skipped ${h2.skipped}, state ${h2.state}`);
      }
    }
    const [{ n: dupes }] = (
      await ctx.db.query<{ n: string }>(
        `SELECT count(*) AS n FROM scanning.upload_observation WHERE batch_id = $1 AND hub_id = 'HUB02' AND outcome = 'DUPLICATE_SAME'`,
        [batchId],
      )
    ).rows as [{ n: string }];
    if (Number(dupes) !== 2 * n) throw new Error(`expected ${2 * n} DUPLICATE_SAME observations from HUB02, found ${dupes}`);

    await ctx.waitFor(
      'every sheet of the batch read',
      async () => {
        const [{ n: pending }] = (
          await ctx.db.query<{ n: string }>(
            `SELECT count(*) AS n FROM scanning.manifest_item m JOIN scanning.sheet s USING (sheet_id) WHERE m.batch_id = $1 AND s.status = 'RECEIVED'`,
            [batchId],
          )
        ).rows as [{ n: string }];
        return Number(pending) === 0 ? true : undefined;
      },
      waitMs,
    );
  },
};
