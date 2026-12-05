import { count, desc, eq, sql } from 'drizzle-orm';
import type { Express } from 'express';
import type { Queue } from 'bullmq';
import { z } from 'zod';
import { enqueueEvent, guard, HttpError, makeEnvelope, newId, STREAMS, type Clock, type Db, type KeyPublished } from '@ph/shared';
import { KEY_KINDS, keyItem, keySetVersion, outbox, recomputeChunk, recomputeRun } from './db/schema.js';
import { marksHistory } from './history.js';
import { enqueuePlan } from './jobs.js';

const QUESTIONS = 150;
const SHIFT_COUNT = 3;
const KEY_LOCK = 0x5c0e;
const RUN_LIST_LIMIT = 20;

const option = z.enum(['A', 'B', 'C', 'D']);
const keySetInput = z.object({
  kind: z.enum(KEY_KINDS),
  reason: z.string().trim().min(1).max(500),
  items: z
    .array(
      z
        .object({
          shift: z.union([z.literal(1), z.literal(2), z.literal(3)]),
          qNo: z.number().int().min(1).max(QUESTIONS),
          correct: z.array(option).max(4),
          dropped: z.boolean(),
        })
        .refine((i) => i.dropped || (i.correct.length > 0 && new Set(i.correct).size === i.correct.length), 'a kept question needs distinct correct options'),
    )
    .length(QUESTIONS * SHIFT_COUNT)
    .refine((items) => new Set(items.map((i) => `${i.shift}:${i.qNo}`)).size === items.length, 'each (shift, qNo) exactly once'),
});
const historyQuery = z.object({ from: z.coerce.number().int().positive().optional(), to: z.coerce.number().int().positive().optional() });
const uuid = z.string().uuid();

const isUniqueViolation = (err: unknown) => (err as { code?: string; cause?: { code?: string } })?.code === '23505' || (err as { cause?: { code?: string } })?.cause?.code === '23505';

export function registerRoutes(app: Express, { db, clock, queue }: { db: Db; clock: Clock; queue: Queue }) {
  app.post('/key-sets', guard.role('board-admin', 'ops'), async (req, res) => {
    const parsed = keySetInput.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'invalid_key_set', parsed.error.issues.slice(0, 5));
    const { kind, reason, items } = parsed.data;
    const runId = newId();
    let version: number;
    try {
      version = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${KEY_LOCK})`);
        const [{ next }] = (await tx.execute(sql`SELECT coalesce(max(version), 0) + 1 AS next FROM scoring.key_set_version`)).rows as [{ next: number }];
        const v = Number(next);
        await tx.insert(keySetVersion).values({ version: v, kind, reason, publishedAt: clock.now().toISOString() });
        await tx.insert(keyItem).values(items.map((i) => ({ version: v, shift: i.shift, qNo: i.qNo, correct: i.correct, dropped: i.dropped })));
        await tx.insert(recomputeRun).values({ runId, keySetVersion: v, status: 'PLANNED', reason, createdAt: clock.now().toISOString() });
        const payload: KeyPublished = { keySetVersion: v, kind, reason };
        await enqueueEvent(tx, outbox, STREAMS.scoring, makeEnvelope('key.published', 1, String(v), payload, clock));
        return v;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'final_key_already_published');
      throw err;
    }
    await enqueuePlan(queue, runId);
    res.status(201).json({ version, runId });
  });

  app.get('/recompute-runs', guard.role('board-admin', 'ops'), async (_req, res) => {
    res.json({ runs: await db.select().from(recomputeRun).orderBy(desc(recomputeRun.keySetVersion)).limit(RUN_LIST_LIMIT) });
  });

  app.get('/recompute-runs/:runId', guard.role('board-admin', 'ops'), async (req, res) => {
    const runId = String(req.params.runId);
    if (!uuid.safeParse(runId).success) throw new HttpError(404, 'not_found');
    const [run] = await db.select().from(recomputeRun).where(eq(recomputeRun.runId, runId));
    if (!run) throw new HttpError(404, 'not_found');
    const chunks = await db.select({ status: recomputeChunk.status, n: count() }).from(recomputeChunk).where(eq(recomputeChunk.runId, runId)).groupBy(recomputeChunk.status);
    res.json({ ...run, chunks: Object.fromEntries(chunks.map((c) => [c.status, c.n])) });
  });

  app.get('/candidates/:candidateId/marks/history', guard.ownCandidate('candidateId'), async (req, res) => {
    const q = historyQuery.safeParse(req.query);
    if (!q.success) throw new HttpError(400, 'invalid_range');
    const history = await marksHistory(db, String(req.params.candidateId), q.data);
    if (!history) throw new HttpError(404, 'not_found');
    res.json(history);
  });
}
