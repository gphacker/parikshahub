import { demoAnswerKey } from '@ph/sheet-codec';
import { expectStatus } from '../client.js';
import type { Ctx } from '../ctx.js';
import type { Scenario } from './types.js';

const SHIFTS = [1, 2, 3] as const;
const OPTIONS = 'ABCD';
const CHANGED_Q = [1, 2, 3];
const DROPPED_Q = 42;
const BASE_WAIT_MS = 120_000;
const WAIT_MS_PER_SHEET = 60;

export type Shift = (typeof SHIFTS)[number];
type Item = { shift: Shift; qNo: number; correct: string[]; dropped: boolean };

const nextOption = (o: string) => OPTIONS[(OPTIONS.indexOf(o) + 1) % OPTIONS.length]!;

export function provisionalKey(): Item[] {
  return SHIFTS.flatMap((shift) => [...demoAnswerKey(shift)].map((c, q) => ({ shift, qNo: q + 1, correct: [c], dropped: false })));
}

/** Shift 1: three answers move to the next option. Shift 2: Q42 is dropped. Shift 3 unchanged. */
export function revisedKey(): Item[] {
  return provisionalKey().map((i) => {
    if (i.shift === 1 && CHANGED_Q.includes(i.qNo)) return { ...i, correct: [nextOption(i.correct[0]!)] };
    if (i.shift === 2 && i.qNo === DROPPED_Q) return { ...i, dropped: true };
    return i;
  });
}

export async function publishAndWait(ctx: Ctx, kind: string, reason: string, items: Item[], waitMs: number) {
  const res = expectStatus(await ctx.api.scoring.request<{ version: number; runId: string }>('POST', '/key-sets', { kind, reason, items }), [201], `publish ${kind} key`);
  const run = await ctx.waitFor(
    `${kind} recompute`,
    async () => {
      const r = (await ctx.api.scoring.request<{ status: string; reason?: string }>('GET', `/recompute-runs/${res.body.runId}`)).body;
      return ['DONE', 'FAILED'].includes(r.status) ? r : undefined;
    },
    waitMs,
  );
  if (run.status !== 'DONE') throw new Error(`${kind} recompute ended ${run.status}: ${run.reason}`);
  ctx.log.info({ kind, ...res.body }, 'recompute done');
  return res.body;
}

/** Uploads the sheets through hub HUB01 and waits until scoring has projected every one (candidate ids share `prefix`). */
export async function uploadAndProject(ctx: Ctx, batchId: string, sheets: Array<{ candidateId: string; shift: Shift }>, prefix: string, waitMs: number): Promise<void> {
  const n = sheets.length;
  const hubRun = expectStatus(
    await ctx.sims.hub.request<{ runId: string }>('POST', '/admin/runs', { hubId: 'HUB01', batchId, seed: ctx.seed, sheets, correctRate: 0.7 }),
    [201],
    'start hub run',
  ).body.runId;
  const uploaded = await ctx.waitFor(
    'hub upload',
    async () => {
      const r = (await ctx.sims.hub.request<{ state: string; uploaded: number; skipped: number }>('GET', `/admin/runs/${hubRun}`)).body;
      return r.state === 'RUNNING' ? undefined : r;
    },
    waitMs,
  );
  if (uploaded.state !== 'DONE' || uploaded.uploaded + uploaded.skipped !== n) throw new Error(`hub upload ended ${uploaded.state} with ${uploaded.uploaded}/${n} uploaded`);

  // A key published before its sheets are projected would normalise an empty shift: wait for scoring to see them all.
  await ctx.waitFor(
    'scoring projected every sheet',
    async () => {
      const [{ c }] = (await ctx.db.query<{ c: string }>(`SELECT count(*) AS c FROM scoring.sheet_proj WHERE candidate_id LIKE $1`, [`${prefix}%`])).rows as [{ c: string }];
      return Number(c) >= n ? true : undefined;
    },
    waitMs,
  );
}

/** Scenario 10: a provisional key, then a revised key that changes three answers and drops a question. */
export const s10: Scenario = {
  id: 10,
  title: 'scoring: revised key with dropped question, incremental rescoring and marks history',
  defaultScale: 3000,
  invariants: [4, 5],
  async run(ctx) {
    const n = ctx.scale;
    const waitMs = BASE_WAIT_MS + n * WAIT_MS_PER_SHEET;
    const stamp = `${ctx.seed}-${Date.now().toString(36)}`;
    const prefix = `K${stamp}-`;
    const sheets = Array.from({ length: n }, (_, i) => ({ candidateId: `${prefix}${i + 1}`, shift: ((i % 3) + 1) as Shift }));

    await uploadAndProject(ctx, `B-${stamp}`, sheets, prefix, waitMs);

    const v1 = await publishAndWait(ctx, 'PROVISIONAL', `scenario 10 provisional ${stamp}`, provisionalKey(), waitMs);
    const v2 = await publishAndWait(ctx, 'REVISED', `scenario 10: shift 1 Q1-3 corrected, shift 2 Q${DROPPED_Q} dropped`, revisedKey(), waitMs);

    const shifts = (await ctx.db.query<{ shift: number }>(`SELECT DISTINCT shift FROM scoring.recompute_chunk WHERE run_id = $1 ORDER BY shift`, [v2.runId])).rows.map((r) => r.shift);
    if (shifts.join() !== '1,2') throw new Error(`revised key rescored shifts [${shifts}], expected [1,2]`);

    const nv = (await ctx.db.query(`SELECT 1 FROM scoring.normalisation_version WHERE key_set_version IN ($1, $2)`, [v1.version, v2.version])).rows;
    if (nv.length !== 2) throw new Error(`expected a normalisation version for key-sets ${v1.version} and ${v2.version}, found ${nv.length}`);

    // A shift-1 candidate who marked the newly correct option for Q1 gains wrong (−1) → right (+4) = 5 quarters.
    const newQ1 = nextOption(demoAnswerKey(1)[0]!);
    const [who] = (
      await ctx.db.query<{ candidate_id: string }>(`SELECT candidate_id FROM scoring.sheet_proj WHERE candidate_id LIKE $1 AND shift = 1 AND substr(responses, 1, 1) = $2 LIMIT 1`, [
        `${prefix}%`,
        newQ1,
      ])
    ).rows;
    if (!who) throw new Error(`no shift-1 candidate marked ${newQ1} for Q1`);
    const hist = expectStatus(
      await ctx.api.scoring.request<{ versions: unknown[]; diff: Array<{ qNo: number; deltaQuarters: number }> }>(
        'GET',
        `/candidates/${who.candidate_id}/marks/history?from=${v1.version}&to=${v2.version}`,
      ),
      [200],
      'marks history',
    ).body;
    const q1 = hist.diff.find((d) => d.qNo === 1);
    if (hist.versions.length !== 2 || q1?.deltaQuarters !== 5) {
      throw new Error(`history for ${who.candidate_id}: ${hist.versions.length} versions, Q1 delta ${q1?.deltaQuarters} (expected 2 versions, +5)`);
    }
  },
};
