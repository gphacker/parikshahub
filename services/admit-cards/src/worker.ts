import { and, eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { createWorker, enqueueEvent, getObject, makeEnvelope, putObject, QUEUES, redisConnection, STREAMS, type AdmitCardGenerated, type Clock, type Db } from '@ph/shared';
import { admitCard, applicantProj, generationRun, outbox, seatProj } from './db/schema.js';
import { qrToken } from './qr.js';
import { renderAdmitCard } from './render.js';

export const WORKER_NAME = 'admitcard-worker';
export const CARD_BUCKET = 'admit-cards';
const PHOTO_BUCKET = 'photos';
const DEFAULT_CONCURRENCY = 8;
/** Cards take well under a second: a short lock means a job held by a crashed worker is picked up again within ~15 s. */
const LOCK_DURATION_MS = 10_000;
const STALLED_INTERVAL_MS = 5_000;

export interface WorkerDeps {
  db: Db;
  clock: Clock;
}

export const cardObjectKey = (applicantId: string, allocationVersion: number, photoVersion: number) => `${applicantId}/${allocationVersion}-${photoVersion}.pdf`;

/**
 * Generates one card. Safe to repeat: the PDF is deterministic (same key, same bytes) and only the
 * PENDING → GENERATED transition emits admitcard.generated, so a retry after a crash emits nothing twice.
 */
export async function processCard(deps: WorkerDeps, cardId: string): Promise<void> {
  const { db } = deps;
  const [card] = await db.select().from(admitCard).where(eq(admitCard.cardId, cardId));
  if (!card || card.status !== 'PENDING') return;
  const [seat] = await db
    .select()
    .from(seatProj)
    .where(and(eq(seatProj.allocationVersion, card.allocationVersion), eq(seatProj.applicantId, card.applicantId)));
  const [applicant] = await db.select().from(applicantProj).where(eq(applicantProj.applicantId, card.applicantId));
  const [run] = await db.select().from(generationRun).where(eq(generationRun.allocationVersion, card.allocationVersion));
  if (!seat || !run) throw new Error(`card ${cardId}: seat or run missing`);
  if (!applicant) throw new Error(`card ${cardId}: applicant ${card.applicantId} not projected yet`);

  const pdf = await renderAdmitCard({
    name: applicant.name,
    applicantId: card.applicantId,
    centreCode: seat.centreCode,
    districtId: seat.districtId,
    shift: seat.shift as 1 | 2 | 3,
    seatNo: seat.seatNo,
    photo: await getObject(PHOTO_BUCKET, applicant.photoKey),
    qrPayload: qrToken(cardId),
    issuedAt: new Date(run.issuedAt),
  });
  const objectKey = cardObjectKey(card.applicantId, card.allocationVersion, card.photoVersion);
  await putObject(CARD_BUCKET, objectKey, pdf, 'application/pdf');

  await db.transaction(async (tx) => {
    const changed = await tx
      .update(admitCard)
      .set({ status: 'GENERATED', objectKey, generatedAt: deps.clock.now().toISOString() })
      .where(and(eq(admitCard.cardId, cardId), eq(admitCard.status, 'PENDING')))
      .returning({ cardId: admitCard.cardId });
    if (changed.length === 0) return;
    const payload: AdmitCardGenerated = { applicantId: card.applicantId, cardId, allocationVersion: card.allocationVersion, photoVersion: card.photoVersion, objectKey };
    await enqueueEvent(tx, outbox, STREAMS.admitCards, makeEnvelope('admitcard.generated', 1, card.applicantId, payload, deps.clock));
  });
}

export function startWorker(deps: WorkerDeps & { redis: Redis }, opts: { concurrency?: number; exit?: (code: number) => unknown } = {}) {
  const connection = redisConnection();
  const worker = createWorker(QUEUES.admitCards, (job) => processCard(deps, job.data.cardId as string), {
    workerName: WORKER_NAME,
    connection,
    redis: deps.redis,
    concurrency: opts.concurrency ?? Number(process.env.WORKER_CONCURRENCY ?? DEFAULT_CONCURRENCY),
    exit: opts.exit,
    workerOpts: { lockDuration: LOCK_DURATION_MS, stalledInterval: STALLED_INTERVAL_MS },
  });
  return {
    async stop() {
      await worker.close();
      connection.disconnect();
    },
  };
}
