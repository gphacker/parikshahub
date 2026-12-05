import { and, asc, between, eq, sql } from 'drizzle-orm';
import type { Queue } from 'bullmq';
import { enqueueEvent, logger, makeEnvelope, STREAMS, type Clock, type Db, type MarksRecomputed, type Tx } from '@ph/shared';
import { normalisationVersion, normalisedMark, outbox, recomputeChunk, recomputeRun, score, sheetProj } from './db/schema.js';
import { enqueueChunks, enqueueNormalise } from './jobs.js';
import { latestDoneVersion, loadKeySet, sameShiftKey, type KeySet } from './keys.js';
import { normalise } from './math/normalise.js';
import { scoreSheet } from './math/score.js';
import { SHIFTS, type Shift } from './math/types.js';

export interface Deps {
  db: Db;
  clock: Clock;
  queue: Queue;
}

export const DEFAULT_CHUNK_SIZE = 1000;
const MARK_BATCH = 5000;

type ProjRow = typeof sheetProj.$inferSelect;

function scoreRow(p: ProjRow, version: number, key: KeySet, at: string) {
  const s = scoreSheet(p.responses, key[p.shift as Shift]);
  return { sheetId: p.sheetId, keySetVersion: version, rawQuarters: s.rawQuarters, correct: s.correct, wrong: s.wrong, blank: s.blank, imageKey: p.imageKey, imageSha256: p.imageSha256, scoredAt: at };
}

async function insertScores(db: Db | Tx, rows: Array<ReturnType<typeof scoreRow>>): Promise<void> {
  for (let i = 0; i < rows.length; i += MARK_BATCH) await db.insert(score).values(rows.slice(i, i + MARK_BATCH)).onConflictDoNothing();
}

const getRun = async (db: Db, runId: string) => (await db.select().from(recomputeRun).where(eq(recomputeRun.runId, runId)))[0];

/**
 * Plans a recompute in one transaction: shifts whose key items changed since the last finished key-set are split
 * into chunks of sheets (ordered by sheet id); unchanged shifts' scores are copied to the new version.
 */
export async function planRun(deps: Deps, runId: string, chunkSize = DEFAULT_CHUNK_SIZE): Promise<void> {
  const run = await getRun(deps.db, runId);
  if (!run || run.status !== 'PLANNED') return;
  const version = run.keySetVersion;
  const key = await loadKeySet(deps.db, version);
  const prev = await latestDoneVersion(deps.db, version);
  const prevKey = prev === undefined ? undefined : await loadKeySet(deps.db, prev);
  const changed = SHIFTS.filter((s) => !prevKey || !sameShiftKey(key[s], prevKey[s]));
  const unchanged = SHIFTS.filter((s) => !changed.includes(s));
  const at = deps.clock.now().toISOString();

  const chunkCount = await deps.db.transaction(async (tx) => {
    for (const shift of unchanged) {
      await tx.execute(sql`
        INSERT INTO scoring.score (sheet_id, key_set_version, raw_quarters, correct, wrong, blank, image_key, image_sha256, scored_at)
        SELECT s.sheet_id, ${version}, s.raw_quarters, s.correct, s.wrong, s.blank, s.image_key, s.image_sha256, ${at}
        FROM scoring.score s JOIN scoring.sheet_proj p ON p.sheet_id = s.sheet_id
        WHERE s.key_set_version = ${prev!} AND p.shift = ${shift}
        ON CONFLICT DO NOTHING`);
    }
    const ranges = changed.length
      ? ((
          await tx.execute(sql`
            SELECT shift, min(sheet_id) AS first, max(sheet_id) AS last
            FROM (SELECT sheet_id, shift, (row_number() OVER (PARTITION BY shift ORDER BY sheet_id) - 1) / ${chunkSize} AS c
                  FROM scoring.sheet_proj WHERE shift IN (${sql.join(changed, sql`, `)})) t
            GROUP BY shift, c ORDER BY shift, c`)
        ).rows as Array<{ shift: number; first: string; last: string }>)
      : [];
    for (let i = 0; i < ranges.length; i += MARK_BATCH) {
      await tx
        .insert(recomputeChunk)
        .values(ranges.slice(i, i + MARK_BATCH).map((r, j) => ({ runId, chunkIndex: i + j, shift: r.shift, firstSheetId: r.first, lastSheetId: r.last, status: 'PENDING' as const })));
    }
    const next = ranges.length ? 'RESCORING' : 'NORMALISING';
    await tx.update(recomputeRun).set({ status: next, chunkCount: ranges.length }).where(and(eq(recomputeRun.runId, runId), eq(recomputeRun.status, 'PLANNED')));
    return ranges.length;
  });
  logger.info({ runId, version, prev, changed, chunkCount }, 'recompute planned');
  if (chunkCount) await enqueueChunks(deps.queue, runId, Array.from({ length: chunkCount }, (_, i) => i));
  else await enqueueNormalise(deps.queue, runId);
}

/** Moves a run to NORMALISING once its last chunk is done, and enqueues the normalisation. */
export async function advanceIfRescored(deps: Deps, runId: string): Promise<void> {
  const moved = await deps.db.execute(sql`
    UPDATE scoring.recompute_run SET status = 'NORMALISING'
    WHERE run_id = ${runId} AND status = 'RESCORING'
      AND NOT EXISTS (SELECT 1 FROM scoring.recompute_chunk WHERE run_id = ${runId} AND status = 'PENDING')
    RETURNING run_id`);
  if (moved.rows.length) await enqueueNormalise(deps.queue, runId);
}

export async function processChunk(deps: Deps, runId: string, chunkIndex: number): Promise<void> {
  const run = await getRun(deps.db, runId);
  if (!run || run.status !== 'RESCORING') return;
  const [chunk] = await deps.db.select().from(recomputeChunk).where(and(eq(recomputeChunk.runId, runId), eq(recomputeChunk.chunkIndex, chunkIndex)));
  if (!chunk) throw new Error(`chunk ${runId}/${chunkIndex} not found`);
  if (chunk.status === 'PENDING') {
    const key = await loadKeySet(deps.db, run.keySetVersion);
    const sheets = await deps.db
      .select()
      .from(sheetProj)
      .where(and(eq(sheetProj.shift, chunk.shift), between(sheetProj.sheetId, chunk.firstSheetId, chunk.lastSheetId)))
      .orderBy(asc(sheetProj.sheetId));
    const at = deps.clock.now().toISOString();
    await deps.db.transaction(async (tx) => {
      await insertScores(tx, sheets.map((p) => scoreRow(p, run.keySetVersion, key, at)));
      await tx.update(recomputeChunk).set({ status: 'DONE' }).where(and(eq(recomputeChunk.runId, runId), eq(recomputeChunk.chunkIndex, chunkIndex)));
    });
  }
  await advanceIfRescored(deps, runId);
}

/** Scores sheets that arrived after the run was planned, so every projected sheet has a score in this version. */
async function scoreLateSheets(deps: Deps, version: number): Promise<number> {
  const late = (
    await deps.db.execute(sql`
      SELECT p.* FROM scoring.sheet_proj p
      WHERE NOT EXISTS (SELECT 1 FROM scoring.score s WHERE s.key_set_version = ${version} AND s.sheet_id = p.sheet_id)`)
  ).rows as Array<{ sheet_id: string; candidate_id: string; shift: number; responses: string; image_key: string; image_sha256: string }>;
  if (!late.length) return 0;
  const key = await loadKeySet(deps.db, version);
  const at = deps.clock.now().toISOString();
  const rows = late.map((r) =>
    scoreRow({ sheetId: r.sheet_id, candidateId: r.candidate_id, shift: r.shift, responses: r.responses, imageKey: r.image_key, imageSha256: r.image_sha256 }, version, key, at),
  );
  await insertScores(deps.db, rows);
  return rows.length;
}

export async function processNormalise(deps: Deps, runId: string): Promise<void> {
  const run = await getRun(deps.db, runId);
  if (!run || run.status !== 'NORMALISING') return;
  const version = run.keySetVersion;
  const late = await scoreLateSheets(deps, version);
  if (late) logger.info({ runId, version, late }, 'scored sheets that arrived during the recompute');

  const input = (
    await deps.db.execute(sql`
      SELECT s.sheet_id AS "sheetId", p.candidate_id AS "candidateId", p.shift, s.raw_quarters AS "rawQuarters",
             (SELECT count(*) FROM scoring.sheet_proj) AS projected
      FROM scoring.score s JOIN scoring.sheet_proj p ON p.sheet_id = s.sheet_id
      WHERE s.key_set_version = ${version}`)
  ).rows as Array<{ sheetId: string; candidateId: string; shift: Shift; rawQuarters: number; projected: string }>;
  const projected = input.length ? Number(input[0]!.projected) : 0;
  if (input.length !== projected) throw new Error(`version ${version}: ${input.length} scores for ${projected} sheets`);

  const result = normalise(input);
  if (!result.ok) {
    await deps.db.update(recomputeRun).set({ status: 'FAILED', reason: result.reason }).where(and(eq(recomputeRun.runId, runId), eq(recomputeRun.status, 'NORMALISING')));
    logger.error({ alert: true, runId, version, reason: result.reason }, 'recompute failed: normalisation impossible');
    return;
  }
  const candidateOf = new Map(input.map((r) => [r.sheetId, r.candidateId]));
  const at = deps.clock.now().toISOString();
  await deps.db.transaction(async (tx) => {
    const [nv] = await tx.insert(normalisationVersion).values({ keySetVersion: version, stats: result.stats, inputCount: input.length, createdAt: at }).returning();
    const marks = result.marks.map((m) => ({ candidateId: candidateOf.get(m.sheetId)!, normalisationVersion: nv!.version, keySetVersion: version, sheetId: m.sheetId, normalised: m.normalised }));
    for (let i = 0; i < marks.length; i += MARK_BATCH) await tx.insert(normalisedMark).values(marks.slice(i, i + MARK_BATCH));
    await tx.update(recomputeRun).set({ status: 'DONE' }).where(eq(recomputeRun.runId, runId));
    const payload: MarksRecomputed = { keySetVersion: version, normalisationVersion: nv!.version, candidateCount: marks.length };
    await enqueueEvent(tx, outbox, STREAMS.scoring, makeEnvelope('marks.recomputed', 1, runId, payload, deps.clock));
  });
}

/** Scores one sheet against one finished key-set (sheets read after that key's recompute). */
export async function processScore(deps: Deps, sheetId: string, version: number): Promise<void> {
  const [p] = await deps.db.select().from(sheetProj).where(eq(sheetProj.sheetId, sheetId));
  if (!p) throw new Error(`sheet ${sheetId} not projected yet`);
  const key = await loadKeySet(deps.db, version);
  await insertScores(deps.db, [scoreRow(p, version, key, deps.clock.now().toISOString())]);
}
