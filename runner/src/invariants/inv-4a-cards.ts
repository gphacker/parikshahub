import { headObject } from '@ph/shared';
import type { Invariant } from './types.js';

const CARD_BUCKET = 'admit-cards';
const HEAD_CONCURRENCY = 32;
const SAMPLE = 5;

/** Invariant 4a: every seat of the active allocation has exactly one generated card, and its PDF exists. */
export const inv4aCards: Invariant = {
  id: '4a',
  title: 'card generation complete',
  async check(ctx) {
    const [active] = (await ctx.db.query<{ allocation_version: number }>('SELECT allocation_version FROM allocation.active_allocation')).rows;
    if (!active) return { ok: false, details: ['no active allocation'] };
    const v = active.allocation_version;
    const [run] = (await ctx.db.query<{ status: string; expected: number }>('SELECT status, expected FROM admitcards.generation_run WHERE allocation_version = $1', [v])).rows;
    if (!run) return { ok: false, details: [`no card generation run for allocation version ${v}`] };

    const details: string[] = [];
    if (run.status !== 'COMPLETE') details.push(`run for version ${v} is ${run.status}`);
    const cards = (
      await ctx.db.query<{ applicant_id: string; object_key: string | null }>(
        `SELECT applicant_id, object_key FROM admitcards.admit_card WHERE allocation_version = $1 AND status = 'GENERATED'`,
        [v],
      )
    ).rows;
    if (cards.length !== run.expected) details.push(`${cards.length} generated cards for ${run.expected} seats`);
    const doubled = (
      await ctx.db.query<{ applicant_id: string }>(
        `SELECT applicant_id FROM admitcards.admit_card WHERE allocation_version = $1 AND status <> 'INVALIDATED'
         GROUP BY applicant_id HAVING count(*) > 1 LIMIT ${SAMPLE}`,
        [v],
      )
    ).rows;
    for (const d of doubled) details.push(`applicant ${d.applicant_id} has more than one live card`);

    const missing: string[] = [];
    for (let i = 0; i < cards.length; i += HEAD_CONCURRENCY) {
      const heads = await Promise.all(
        cards.slice(i, i + HEAD_CONCURRENCY).map(async (c) => ({ c, exists: c.object_key ? (await headObject(CARD_BUCKET, c.object_key)).exists : false })),
      );
      for (const h of heads) if (!h.exists) missing.push(h.c.applicant_id);
    }
    if (missing.length) details.push(`${missing.length} card PDF(s) missing, e.g. ${missing.slice(0, SAMPLE).join(', ')}`);
    return { ok: details.length === 0, details: details.length ? details : [`${cards.length} cards generated for version ${v}, all PDFs present`] };
  },
};
