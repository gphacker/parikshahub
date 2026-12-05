import { asc, eq, sql } from 'drizzle-orm';
import type { Db } from '@ph/shared';
import { keySetVersion, sheetProj } from './db/schema.js';
import { latestDoneVersion, loadKeySet } from './keys.js';
import { keyDiff, type KeyDiffItem } from './math/keyDiff.js';
import type { Shift } from './math/types.js';

export interface HistoryVersion {
  keySetVersion: number;
  kind: string;
  rawQuarters: number | null;
  normalised: string | null;
  normalisationVersion: number | null;
}

export interface MarksHistory {
  candidateId: string;
  from: number | null;
  to: number | null;
  versions: HistoryVersion[];
  diff: KeyDiffItem[];
}

/**
 * A candidate's marks under every finished key-set between `from` and `to` (default: the first provisional key to
 * the latest finished one), and why they moved between those two keys, question by question.
 */
export async function marksHistory(db: Db, candidateId: string, range: { from?: number; to?: number }): Promise<MarksHistory | undefined> {
  const [sheet] = await db.select().from(sheetProj).where(eq(sheetProj.candidateId, candidateId));
  if (!sheet) return undefined;
  const keys = await db.select().from(keySetVersion).orderBy(asc(keySetVersion.version));
  const from = range.from ?? (keys.find((k) => k.kind === 'PROVISIONAL') ?? keys[0])?.version;
  const to = range.to ?? (await latestDoneVersion(db));
  if (from === undefined || to === undefined || from > to) return { candidateId, from: from ?? null, to: to ?? null, versions: [], diff: [] };

  const versions = (
    await db.execute(sql`
      SELECT k.version AS "keySetVersion", k.kind, s.raw_quarters AS "rawQuarters", nm.normalised, nm.normalisation_version AS "normalisationVersion"
      FROM scoring.key_set_version k
      JOIN scoring.recompute_run r ON r.key_set_version = k.version AND r.status = 'DONE'
      LEFT JOIN scoring.score s ON s.key_set_version = k.version AND s.sheet_id = ${sheet.sheetId}
      LEFT JOIN scoring.normalised_mark nm ON nm.key_set_version = k.version AND nm.candidate_id = ${candidateId}
      WHERE k.version BETWEEN ${from} AND ${to}
      ORDER BY k.version`)
  ).rows as unknown as HistoryVersion[];

  const known = new Set(keys.map((k) => k.version));
  const shift = sheet.shift as Shift;
  const diff = known.has(from) && known.has(to) && from !== to ? keyDiff(sheet.responses, (await loadKeySet(db, from))[shift], (await loadKeySet(db, to))[shift]) : [];
  return { candidateId, from, to, versions, diff };
}
