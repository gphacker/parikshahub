import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Express, Request } from 'express';
import type { Queue } from 'bullmq';
import { z } from 'zod';
import { enqueueEvent, guard, HttpError, logger, makeEnvelope, putObject, STREAMS, type Clock, type Db, type SheetDuplicateDetected } from '@ph/shared';
import { batch, manifestItem, outbox, sheet, uploadObservation } from './db/schema.js';
import { enqueueRead } from './jobs.js';

export const SHEET_BUCKET = 'sheets';
const MAX_MANIFEST = 50_000;
const id = z.string().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/);
const manifestInput = z.object({
  batchId: id,
  manifest: z.array(z.object({ sheetId: id, sha256: z.string().regex(/^[0-9a-f]{64}$/) })).min(1).max(MAX_MANIFEST),
});

export const sheetObjectKey = (sheetId: string, sha256: string) => `${sheetId}/${sha256}.png`;
const hubOf = (req: Request) => req.auth!.sub;

function sameManifest(a: Array<{ sheetId: string; sha256: string }>, b: Array<{ sheetId: string; sha256: string }>): boolean {
  if (a.length !== b.length) return false;
  const m = new Map(a.map((i) => [i.sheetId, i.sha256]));
  return b.every((i) => m.get(i.sheetId) === i.sha256);
}

export function registerRoutes(app: Express, { db, clock, queue }: { db: Db; clock: Clock; queue: Queue }) {
  app.post('/batches', guard.role('hub'), async (req, res) => {
    const { batchId, manifest } = manifestInput.parse(req.body);
    if (new Set(manifest.map((m) => m.sheetId)).size !== manifest.length) throw new HttpError(400, 'duplicate_sheet_in_manifest');
    const created = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(batch)
        .values({ batchId, hubId: hubOf(req), manifestCount: manifest.length, status: 'OPEN', createdAt: clock.now().toISOString() })
        .onConflictDoNothing()
        .returning();
      if (inserted.length === 0) return false;
      for (let i = 0; i < manifest.length; i += 5000) {
        await tx.insert(manifestItem).values(manifest.slice(i, i + 5000).map((m) => ({ batchId, ...m })));
      }
      return true;
    });
    if (created) return void res.status(201).json({ batchId, manifestCount: manifest.length });
    const existing = await db.select({ sheetId: manifestItem.sheetId, sha256: manifestItem.sha256 }).from(manifestItem).where(eq(manifestItem.batchId, batchId));
    if (!sameManifest(existing, manifest)) throw new HttpError(409, 'manifest_mismatch');
    res.status(200).json({ batchId, manifestCount: manifest.length });
  });

  app.put('/batches/:batchId/sheets/:sheetId', guard.role('hub'), async (req, res) => {
    const batchId = String(req.params.batchId);
    const sheetId = String(req.params.sheetId);
    const [item] = await db.select().from(manifestItem).where(and(eq(manifestItem.batchId, batchId), eq(manifestItem.sheetId, sheetId)));
    if (!item) throw new HttpError(404, 'not_in_manifest');
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const sha256 = createHash('sha256').update(body).digest('hex');
    if (sha256 !== item.sha256) throw new HttpError(422, 'sha256_mismatch', { expected: item.sha256, received: sha256 });

    const observe = (outcome: (typeof uploadObservation.$inferInsert)['outcome'], tx: Pick<Db, 'insert'> = db) =>
      tx.insert(uploadObservation).values({ sheetId, batchId, hubId: hubOf(req), sha256, outcome, at: clock.now().toISOString() });

    const answerDuplicate = async (stored: { sha256: string }) => {
      if (stored.sha256 === sha256) {
        await observe('DUPLICATE_SAME');
        return void res.status(200).json({ outcome: 'DUPLICATE_SAME' });
      }
      await db.transaction(async (tx) => {
        await observe('DUPLICATE_DIFFERENT', tx);
        const payload: SheetDuplicateDetected = { sheetId, storedSha256: stored.sha256, newSha256: sha256, hubId: hubOf(req) };
        await enqueueEvent(tx, outbox, STREAMS.scanning, makeEnvelope('sheet.duplicate_detected', 1, sheetId, payload, clock));
      });
      logger.warn({ alert: true, sheetId, hubId: hubOf(req) }, 'different image uploaded for an already stored sheet');
      res.status(409).json({ error: 'duplicate_different', outcome: 'DUPLICATE_DIFFERENT' });
    };

    const [existing] = await db.select({ sha256: sheet.sha256 }).from(sheet).where(eq(sheet.sheetId, sheetId));
    if (existing) return answerDuplicate(existing);

    const objectKey = sheetObjectKey(sheetId, sha256);
    await putObject(SHEET_BUCKET, objectKey, body, 'image/png');
    const stored = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(sheet)
        .values({ sheetId, sha256, objectKey, firstBatchId: batchId, status: 'RECEIVED', receivedAt: clock.now().toISOString() })
        .onConflictDoNothing()
        .returning({ sheetId: sheet.sheetId });
      if (inserted.length === 0) return false;
      await observe('STORED', tx);
      await tx.execute(sql`
        UPDATE scanning.batch b SET status = 'COMPLETE'
        WHERE b.status = 'OPEN' AND b.batch_id IN (SELECT batch_id FROM scanning.manifest_item WHERE sheet_id = ${sheetId})
          AND NOT EXISTS (SELECT 1 FROM scanning.manifest_item m LEFT JOIN scanning.sheet s USING (sheet_id)
                          WHERE m.batch_id = b.batch_id AND s.sheet_id IS NULL)`);
      return true;
    });
    if (!stored) {
      // lost a race with a concurrent upload of the same sheet
      const [winner] = await db.select({ sha256: sheet.sha256 }).from(sheet).where(eq(sheet.sheetId, sheetId));
      return answerDuplicate(winner!);
    }
    // After commit; if this enqueue is lost the reconciler re-enqueues RECEIVED sheets.
    await enqueueRead(queue, sheetId, sha256).catch((err) => logger.warn({ err, sheetId }, 'enqueue read failed; reconciler will retry'));
    res.status(201).json({ outcome: 'STORED' });
  });

  app.get('/batches/:batchId', guard.role('hub', 'ops', 'board-admin'), async (req, res) => {
    const batchId = String(req.params.batchId);
    const [b] = await db.select().from(batch).where(eq(batch.batchId, batchId));
    if (!b) throw new HttpError(404, 'not_found');
    const missing = (
      await db.execute<{ sheet_id: string }>(sql`
        SELECT m.sheet_id FROM scanning.manifest_item m LEFT JOIN scanning.sheet s USING (sheet_id)
        WHERE m.batch_id = ${batchId} AND s.sheet_id IS NULL ORDER BY m.sheet_id`)
    ).rows.map((r) => r.sheet_id);
    res.json({ batchId, hubId: b.hubId, status: b.status, manifestCount: b.manifestCount, received: b.manifestCount - missing.length, missing });
  });
}
