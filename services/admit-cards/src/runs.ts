import { and, eq, sql } from 'drizzle-orm';
import type { Queue } from 'bullmq';
import { enqueueBulk, logger, seatsOutputHash, type Db, type PublishedSeat, type Queryable } from '@ph/shared';
import { admitCard, generationRun } from './db/schema.js';

const ENQUEUE_BATCH = 1000;

export const cardJobId = (applicantId: string, allocationVersion: number, photoVersion: number) => `card:${applicantId}:${allocationVersion}:${photoVersion}`;

/**
 * Starts card generation for an allocation version once — and only once — every chunk is in and the seats
 * hash to exactly what allocation published. Called after each chunk and after the finalised event.
 */
export async function tryStartRun(tx: Queryable, allocationVersion: number): Promise<boolean> {
  const [run] = await tx.select().from(generationRun).where(eq(generationRun.allocationVersion, allocationVersion)).for('update');
  if (!run || run.status !== 'WAITING_CHUNKS') return false;
  const [chunks] = (
    await tx.execute<{ n: string; total: number | null }>(
      sql`SELECT count(*) AS n, max(chunk_count) AS total FROM admitcards.seat_chunk WHERE allocation_version = ${allocationVersion}`,
    )
  ).rows;
  if (!chunks?.total || Number(chunks.n) < chunks.total) return false;

  const seats = (
    await tx.execute<Record<string, unknown>>(sql`
      SELECT applicant_id AS "applicantId", centre_id AS "centreId", centre_code AS "centreCode",
             district_id AS "districtId", shift, seat_no AS "seatNo"
      FROM admitcards.seat_proj WHERE allocation_version = ${allocationVersion}
      ORDER BY centre_id COLLATE "C", shift, seat_no`)
  ).rows as unknown as PublishedSeat[];
  if (seats.length !== run.expected || seatsOutputHash(seats) !== run.outputHash) {
    logger.error({ alert: true, allocationVersion, seats: seats.length, expected: run.expected }, 'admit-card run held: seats do not match the finalised allocation');
    return false;
  }

  await tx.execute(sql`
    INSERT INTO admitcards.admit_card (card_id, applicant_id, allocation_version, photo_version, status)
    SELECT gen_random_uuid(), s.applicant_id, s.allocation_version, coalesce(p.photo_version, 1), 'PENDING'
    FROM admitcards.seat_proj s LEFT JOIN admitcards.applicant_proj p USING (applicant_id)
    WHERE s.allocation_version = ${allocationVersion}
    ON CONFLICT DO NOTHING`);
  await tx.execute(sql`
    UPDATE admitcards.admit_card SET status = 'INVALIDATED'
    WHERE allocation_version < ${allocationVersion} AND status <> 'INVALIDATED'`);
  await tx.update(generationRun).set({ status: 'QUEUED' }).where(eq(generationRun.allocationVersion, allocationVersion));
  return true;
}

/** (Re-)enqueues every PENDING card of a version. Job ids are stable, so re-enqueueing never duplicates work. */
export async function enqueuePending(db: Db, queue: Queue, allocationVersion: number): Promise<number> {
  const pending = await db
    .select({ cardId: admitCard.cardId, applicantId: admitCard.applicantId, photoVersion: admitCard.photoVersion })
    .from(admitCard)
    .where(and(eq(admitCard.allocationVersion, allocationVersion), eq(admitCard.status, 'PENDING')));
  for (let i = 0; i < pending.length; i += ENQUEUE_BATCH) {
    await enqueueBulk(
      queue,
      pending.slice(i, i + ENQUEUE_BATCH).map((c) => ({ name: 'card', data: { cardId: c.cardId }, jobId: cardJobId(c.applicantId, allocationVersion, c.photoVersion) })),
    );
  }
  return pending.length;
}
