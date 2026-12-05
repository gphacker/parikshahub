import { createHash } from 'node:crypto';
import { getObject } from '@ph/shared';
import type { Invariant } from './types.js';

const SHEET_BUCKET = 'sheets';
const FETCH_CONCURRENCY = 16;
const SAMPLE = 5;
const KEY_ITEMS = 450;

/**
 * Invariant 5: every published mark traces back to a normalisation, a key-set, a score under that key, and the
 * exact sheet image that score was computed from.
 */
export const inv05Traceability: Invariant = {
  id: 5,
  title: 'every mark traceable to its key, score and sheet image',
  async check(ctx) {
    const details: string[] = [];
    const one = async (q: string) => Number((await ctx.db.query<{ n: string }>(q)).rows[0]!.n);

    const orphanNorm = await one(`
      SELECT count(*) AS n FROM scoring.normalised_mark m
      LEFT JOIN scoring.normalisation_version v ON v.version = m.normalisation_version AND v.key_set_version = m.key_set_version
      LEFT JOIN scoring.key_set_version k ON k.version = m.key_set_version
      WHERE v.version IS NULL OR k.version IS NULL`);
    if (orphanNorm) details.push(`${orphanNorm} mark(s) without their normalisation version or key-set`);

    const unscored = await one(`
      SELECT count(*) AS n FROM scoring.normalised_mark m
      LEFT JOIN scoring.score s ON s.sheet_id = m.sheet_id AND s.key_set_version = m.key_set_version
      WHERE s.sheet_id IS NULL`);
    if (unscored) details.push(`${unscored} mark(s) without a score under their key-set`);

    const imageMismatch = await one(`
      SELECT count(*) AS n FROM scoring.score s
      LEFT JOIN scanning.sheet sh ON sh.sheet_id = s.sheet_id
      WHERE sh.sheet_id IS NULL OR sh.object_key <> s.image_key OR sh.sha256 <> s.image_sha256`);
    if (imageMismatch) details.push(`${imageMismatch} score(s) whose image does not match the stored sheet`);

    const badKeys = (
      await ctx.db.query<{ version: number; n: string }>(`
        SELECT k.version, count(i.q_no) AS n FROM scoring.key_set_version k
        LEFT JOIN scoring.key_item i ON i.version = k.version GROUP BY k.version HAVING count(i.q_no) <> ${KEY_ITEMS}`)
    ).rows;
    for (const k of badKeys.slice(0, SAMPLE)) details.push(`key-set ${k.version} has ${k.n} items, not ${KEY_ITEMS}`);

    // The images behind the latest published marks must still exist, byte for byte.
    const images = (
      await ctx.db.query<{ image_key: string; image_sha256: string }>(`
        SELECT DISTINCT s.image_key, s.image_sha256 FROM scoring.normalised_mark m
        JOIN scoring.score s ON s.sheet_id = m.sheet_id AND s.key_set_version = m.key_set_version
        WHERE m.normalisation_version = (SELECT max(version) FROM scoring.normalisation_version)`)
    ).rows;
    const damaged: string[] = [];
    for (let i = 0; i < images.length; i += FETCH_CONCURRENCY) {
      await Promise.all(
        images.slice(i, i + FETCH_CONCURRENCY).map(async (img) => {
          const bytes = await getObject(SHEET_BUCKET, img.image_key).catch(() => undefined);
          if (!bytes || createHash('sha256').update(bytes).digest('hex') !== img.image_sha256) damaged.push(img.image_key);
        }),
      );
    }
    if (damaged.length) details.push(`${damaged.length} image(s) behind published marks missing or altered, e.g. ${damaged.slice(0, SAMPLE).join(', ')}`);

    const marks = await one('SELECT count(*) AS n FROM scoring.normalised_mark');
    return { ok: details.length === 0, details: details.length ? details : [`${marks} marks traced; ${images.length} latest images verified`] };
  },
};
