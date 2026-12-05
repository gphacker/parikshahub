import type { AllocationFinalised, ApplicantRegistered, EventHandler, SeatsAssigned } from '@ph/shared';
import { applicantProj, generationRun, seatChunk, seatProj } from './db/schema.js';
import { tryStartRun } from './runs.js';

/** onRunStarted fires after a handler started a run (its transaction may still be committing). */
export function handlers(onRunStarted: (allocationVersion: number) => void): Record<string, EventHandler> {
  return {
    'applicant.registered': async (p: ApplicantRegistered, _env, tx) => {
      const cols = { name: p.name, dob: p.dob, photoKey: p.photo.key, photoVersion: p.photo.version };
      await tx.insert(applicantProj).values({ applicantId: p.applicantId, ...cols }).onConflictDoUpdate({ target: applicantProj.applicantId, set: cols });
    },
    'allocation.seats_assigned': async (p: SeatsAssigned, _env, tx) => {
      await tx
        .insert(seatChunk)
        .values({ allocationVersion: p.allocationVersion, chunkIndex: p.chunkIndex, chunkCount: p.chunkCount, chunkHash: p.chunkHash })
        .onConflictDoNothing();
      if (p.seats.length) {
        await tx
          .insert(seatProj)
          .values(p.seats.map((s) => ({ allocationVersion: p.allocationVersion, ...s })))
          .onConflictDoNothing();
      }
      if (await tryStartRun(tx, p.allocationVersion)) onRunStarted(p.allocationVersion);
    },
    'allocation.finalised': async (p: AllocationFinalised, env, tx) => {
      await tx
        .insert(generationRun)
        .values({ allocationVersion: p.allocationVersion, expected: p.seatCount, outputHash: p.outputHash, status: 'WAITING_CHUNKS', issuedAt: env.occurredAt })
        .onConflictDoNothing();
      if (await tryStartRun(tx, p.allocationVersion)) onRunStarted(p.allocationVersion);
    },
  };
}
