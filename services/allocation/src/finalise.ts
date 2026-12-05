import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { enqueueEvents, makeEnvelope, STREAMS, type AllocationFinalised, type Clock, type Db, type EventEnvelope, type Seat, type SeatsAssigned } from '@ph/shared';
import { canonicalJson } from './algorithm/hash.js';
import { activeAllocation, EXAM_ID, outbox, run } from './db/schema.js';

export const EVENT_CHUNK = 5000;

/**
 * Makes a WRITTEN run the active allocation, atomically: new version number, active pointer,
 * every seats_assigned chunk and the closing finalised event all commit together or not at all.
 */
export async function finalise(deps: { db: Db; clock: Clock }, runId: string): Promise<void> {
  await deps.db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('allocation.finalise'))`);
    const [r] = await tx.select().from(run).where(eq(run.runId, runId)).for('update');
    if (!r) throw new Error(`run ${runId} not found`);
    if (r.status === 'FINALISED') return;
    if (r.status !== 'WRITTEN') throw new Error(`run ${runId} is ${r.status}, not WRITTEN`);

    const [{ next }] = (await tx.execute<{ next: number }>(sql`SELECT coalesce(max(allocation_version), 0) + 1 AS next FROM allocation.run`)).rows as [{ next: number }];
    const allocationVersion = Number(next);
    const seats = (
      await tx.execute<Seat>(sql`
        SELECT applicant_id AS "applicantId", centre_id AS "centreId", centre_code AS "centreCode",
               district_id AS "districtId", shift, seat_no AS "seatNo"
        FROM allocation.seat WHERE run_id = ${runId}
        ORDER BY centre_id COLLATE "C", shift, seat_no`)
    ).rows;

    const chunkCount = Math.max(1, Math.ceil(seats.length / EVENT_CHUNK));
    const events: Array<{ stream: string; envelope: EventEnvelope }> = Array.from({ length: chunkCount }, (_, chunkIndex) => {
      const chunk = seats.slice(chunkIndex * EVENT_CHUNK, (chunkIndex + 1) * EVENT_CHUNK);
      const payload: SeatsAssigned = {
        runId,
        allocationVersion,
        chunkIndex,
        chunkCount,
        seats: chunk,
        chunkHash: createHash('sha256').update(canonicalJson(chunk)).digest('hex'),
      };
      return { stream: STREAMS.allocation, envelope: makeEnvelope('allocation.seats_assigned', 1, runId, payload, deps.clock) };
    });
    const done: AllocationFinalised = { runId, allocationVersion, seatCount: seats.length, outputHash: r.outputHash! };
    events.push({ stream: STREAMS.allocation, envelope: makeEnvelope('allocation.finalised', 1, runId, done, deps.clock) });
    await enqueueEvents(tx, outbox, events);

    await tx
      .insert(activeAllocation)
      .values({ examId: EXAM_ID, runId, allocationVersion })
      .onConflictDoUpdate({ target: activeAllocation.examId, set: { runId, allocationVersion } });
    await tx.update(run).set({ status: 'FINALISED', allocationVersion }).where(eq(run.runId, runId));
  });
}
