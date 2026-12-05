import { and, asc, desc, eq, lt } from 'drizzle-orm';
import type { Db, Tx } from '@ph/shared';
import { keyItem, recomputeRun } from './db/schema.js';
import { SHIFTS, type Shift, type ShiftKey } from './math/types.js';

export type KeySet = Record<Shift, ShiftKey>;

export async function loadKeySet(db: Db | Tx, version: number): Promise<KeySet> {
  const items = await db.select().from(keyItem).where(eq(keyItem.version, version)).orderBy(asc(keyItem.shift), asc(keyItem.qNo));
  const set = { 1: [], 2: [], 3: [] } as KeySet;
  for (const it of items) set[it.shift as Shift].push({ qNo: it.qNo, correct: it.correct, dropped: it.dropped });
  for (const s of SHIFTS) if (set[s].length !== 150) throw new Error(`key set ${version} shift ${s} has ${set[s].length} items`);
  return set;
}

const norm = (k: ShiftKey) => k.map((i) => `${i.qNo}:${i.dropped ? 'x' : ''}:${[...i.correct].sort().join('')}`).join('|');
export const sameShiftKey = (a: ShiftKey, b: ShiftKey) => norm(a) === norm(b);

/** The newest key-set version, older than `before` if given, whose recompute finished. */
export async function latestDoneVersion(db: Db | Tx, before?: number): Promise<number | undefined> {
  const [row] = await db
    .select({ v: recomputeRun.keySetVersion })
    .from(recomputeRun)
    .where(before === undefined ? eq(recomputeRun.status, 'DONE') : and(eq(recomputeRun.status, 'DONE'), lt(recomputeRun.keySetVersion, before)))
    .orderBy(desc(recomputeRun.keySetVersion))
    .limit(1);
  return row?.v;
}
