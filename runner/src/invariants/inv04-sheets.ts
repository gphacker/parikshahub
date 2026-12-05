import { createHash } from 'node:crypto';
import { getObject } from '@ph/shared';
import type { Ctx } from '../ctx.js';
import type { Invariant } from './types.js';

const SHEET_BUCKET = 'sheets';
const FETCH_CONCURRENCY = 16;
const SAMPLE = 5;
const SCORING_CATCH_UP_MS = 60_000;

/**
 * Scoring part: the latest finished key-set has a score for every projected sheet (late sheets are scored against it
 * asynchronously, so this waits briefly for them); an older finished key-set has at least the scores it normalised.
 */
async function scoringGaps(ctx: Ctx): Promise<string[]> {
  const gaps = async () =>
    (
      await ctx.db.query<{ version: number; latest: boolean; scores: string; expected: string }>(
        `WITH done AS (SELECT key_set_version AS version, key_set_version = max(key_set_version) OVER () AS latest
                       FROM scoring.recompute_run WHERE status = 'DONE')
         SELECT d.version, d.latest,
                (SELECT count(*) FROM scoring.score s WHERE s.key_set_version = d.version) AS scores,
                CASE WHEN d.latest THEN (SELECT count(*) FROM scoring.sheet_proj)
                     ELSE (SELECT input_count FROM scoring.normalisation_version n WHERE n.key_set_version = d.version) END AS expected
         FROM done d`,
      )
    ).rows
      .filter((r) => (r.latest ? Number(r.scores) !== Number(r.expected) : Number(r.scores) < Number(r.expected)))
      .map((r) => `key-set ${r.version}: ${r.scores} scores for ${r.expected} sheets`);
  try {
    return await ctx.waitFor('scores catch up with projected sheets', async () => ((await gaps()).length ? undefined : []), SCORING_CATCH_UP_MS);
  } catch {
    return gaps();
  }
}

/** Invariant 4 (scanning part): every manifest sheet stored exactly once, bytes intact, read at most once. */
export const inv04Sheets: Invariant = {
  id: 4,
  title: 'every sheet stored once, intact, read once, and scored',
  async check(ctx) {
    const details: string[] = [];
    const count = async (q: string) => Number((await ctx.db.query<{ n: string }>(q)).rows[0]!.n);

    const missing = await count(`SELECT count(*) AS n FROM scanning.manifest_item m LEFT JOIN scanning.sheet s USING (sheet_id) WHERE s.sheet_id IS NULL`);
    if (missing) details.push(`${missing} manifest item(s) with no stored sheet`);
    const stuck = await count(`SELECT count(*) AS n FROM scanning.sheet WHERE status = 'RECEIVED'`);
    if (stuck) details.push(`${stuck} sheet(s) still RECEIVED (never read)`);
    const reread = (
      await ctx.db.query<{ sheet_id: string }>(
        `SELECT envelope->'payload'->>'sheetId' AS sheet_id FROM scanning.outbox WHERE envelope->>'type' = 'sheet.read'
         GROUP BY 1 HAVING count(*) > 1 LIMIT ${SAMPLE}`,
      )
    ).rows;
    for (const r of reread) details.push(`sheet ${r.sheet_id} read more than once`);

    const sheets = (await ctx.db.query<{ sheet_id: string; object_key: string; sha256: string }>('SELECT sheet_id, object_key, sha256 FROM scanning.sheet')).rows;
    const damaged: string[] = [];
    for (let i = 0; i < sheets.length; i += FETCH_CONCURRENCY) {
      await Promise.all(
        sheets.slice(i, i + FETCH_CONCURRENCY).map(async (s) => {
          const bytes = await getObject(SHEET_BUCKET, s.object_key).catch(() => undefined);
          if (!bytes || createHash('sha256').update(bytes).digest('hex') !== s.sha256) damaged.push(s.sheet_id);
        }),
      );
    }
    if (damaged.length) details.push(`${damaged.length} stored image(s) missing or altered, e.g. ${damaged.slice(0, SAMPLE).join(', ')}`);
    details.push(...(await scoringGaps(ctx)));
    return { ok: details.length === 0, details: details.length ? details : [`${sheets.length} sheets stored once and intact; none pending`] };
  },
};
