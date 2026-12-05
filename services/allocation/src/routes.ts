import { desc, eq, sql } from 'drizzle-orm';
import type { Express } from 'express';
import type { Queue } from 'bullmq';
import { z } from 'zod';
import { enqueue, guard, HttpError, newId, type Clock, type Db } from '@ph/shared';
import { run, RUN_MODES } from './db/schema.js';
import { loadDemoCentres } from './demoCentres.js';

const MAX_CAPACITY_FACTOR = 10;
const RUN_LIST_LIMIT = 20;

export function registerRoutes(app: Express, { db, clock, queue }: { db: Db; clock: Clock; queue: Queue }) {
  app.post('/runs', guard.role('board-admin', 'ops'), async (req, res) => {
    const { mode } = z.object({ mode: z.enum(RUN_MODES) }).parse(req.body);
    const runId = newId();
    await db.insert(run).values({ runId, mode, status: 'QUEUED', createdAt: clock.now().toISOString() });
    await enqueue(queue, 'allocate', { runId }, { jobId: `allocate:${runId}` });
    res.status(202).json({ runId });
  });

  app.get('/runs', guard.role('board-admin', 'ops'), async (_req, res) => {
    const runs = await db.select().from(run).orderBy(desc(run.createdAt)).limit(RUN_LIST_LIMIT);
    res.json({ runs: runs.map((r) => ({ ...r, reasons: r.reasons ?? [] })) });
  });

  app.get('/runs/:runId', guard.role('board-admin', 'ops'), async (req, res) => {
    const runId = z.string().uuid().safeParse(req.params.runId);
    if (!runId.success) throw new HttpError(404, 'not_found');
    const [r] = await db.select().from(run).where(eq(run.runId, runId.data));
    if (!r) throw new HttpError(404, 'not_found');
    const [{ n }] = (await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM allocation.seat WHERE run_id = ${r.runId}`)).rows as [{ n: string }];
    res.json({ ...r, reasons: r.reasons ?? [], seatCount: Number(n) });
  });

  app.get('/candidates/:applicantId/seat', guard.ownCandidate('applicantId'), async (req, res) => {
    const [s] = (
      await db.execute(sql`
        SELECT s.applicant_id AS "applicantId", s.centre_id AS "centreId", s.centre_code AS "centreCode",
               s.district_id AS "districtId", s.shift, s.seat_no AS "seatNo", a.allocation_version AS "allocationVersion"
        FROM allocation.active_allocation a JOIN allocation.seat s ON s.run_id = a.run_id
        WHERE s.applicant_id = ${String(req.params.applicantId)}`)
    ).rows;
    if (!s) throw new HttpError(404, 'no_seat');
    res.json(s);
  });

  /** Scenario / demo only (behind the faults guard): regenerates the demo centres at a capacity factor. */
  app.put('/admin/centres', guard.faults, async (req, res) => {
    const { capacityFactor } = z.object({ capacityFactor: z.number().positive().max(MAX_CAPACITY_FACTOR) }).parse(req.body);
    res.json(await loadDemoCentres(db, capacityFactor));
  });
}
