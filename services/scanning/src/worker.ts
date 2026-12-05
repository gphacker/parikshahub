import { and, eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { CorruptImageError, decodeSheet, type DecodeResult } from '@ph/sheet-codec';
import { createWorker, enqueueEvent, getObject, logger, makeEnvelope, QUEUES, redisConnection, STREAMS, type Clock, type Db, type SheetRead, type SheetUnreadable } from '@ph/shared';
import { outbox, sheet } from './db/schema.js';
import { SHEET_BUCKET } from './routes.js';

export const WORKER_NAME = 'ingest-worker';
const DEFAULT_CONCURRENCY = 4;

type Outcome = { status: 'READ'; data: Extract<DecodeResult, { kind: 'read' }>['data'] } | { status: 'UNREADABLE' | 'CORRUPT'; reason: string };

function classify(png: Buffer, sheetId: string): Outcome {
  try {
    const result = decodeSheet(png);
    if (result.kind === 'unreadable') return { status: 'UNREADABLE', reason: result.reason };
    // the marks must belong to the sheet they were uploaded as
    if (result.data.sheetId !== sheetId) return { status: 'UNREADABLE', reason: 'sheet_id_mismatch' };
    return { status: 'READ', data: result.data };
  } catch (err) {
    if (err instanceof CorruptImageError) return { status: 'CORRUPT', reason: 'corrupt' };
    throw err;
  }
}

/**
 * Reads one stored sheet. A corrupt or unreadable image completes the job (it never blocks the queue);
 * only the RECEIVED → final transition emits an event, so a repeated job emits nothing twice.
 */
export async function processSheet(deps: { db: Db; clock: Clock }, sheetId: string): Promise<void> {
  const [row] = await deps.db.select().from(sheet).where(eq(sheet.sheetId, sheetId));
  if (!row || row.status !== 'RECEIVED') return;
  const outcome = classify(await getObject(SHEET_BUCKET, row.objectKey), sheetId);
  if (outcome.status === 'CORRUPT') logger.error({ alert: true, sheetId, objectKey: row.objectKey }, 'corrupt sheet image');

  await deps.db.transaction(async (tx) => {
    const fields = outcome.status === 'READ' ? { candidateId: outcome.data.candidateId, shift: outcome.data.shift, responses: outcome.data.responses } : {};
    const changed = await tx
      .update(sheet)
      .set({ status: outcome.status, ...fields })
      .where(and(eq(sheet.sheetId, sheetId), eq(sheet.status, 'RECEIVED')))
      .returning({ sheetId: sheet.sheetId });
    if (changed.length === 0) return;
    if (outcome.status === 'READ') {
      const payload: SheetRead = { sheetId, ...fields, imageKey: row.objectKey, imageSha256: row.sha256 } as SheetRead;
      await enqueueEvent(tx, outbox, STREAMS.scanning, makeEnvelope('sheet.read', 1, sheetId, payload, deps.clock));
    } else {
      const payload: SheetUnreadable = { sheetId, imageKey: row.objectKey, reason: outcome.reason };
      await enqueueEvent(tx, outbox, STREAMS.scanning, makeEnvelope('sheet.unreadable', 1, sheetId, payload, deps.clock));
    }
  });
}

export function startWorker(deps: { db: Db; clock: Clock; redis: Redis }, opts: { concurrency?: number; exit?: (code: number) => unknown } = {}) {
  const connection = redisConnection();
  const worker = createWorker(QUEUES.sheetIngest, (job) => processSheet(deps, job.data.sheetId as string), {
    workerName: WORKER_NAME,
    connection,
    redis: deps.redis,
    concurrency: opts.concurrency ?? Number(process.env.WORKER_CONCURRENCY ?? DEFAULT_CONCURRENCY),
    exit: opts.exit,
  });
  return {
    async stop() {
      await worker.close();
      connection.disconnect();
    },
  };
}
