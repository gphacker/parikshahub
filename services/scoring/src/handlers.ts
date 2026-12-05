import { eq } from 'drizzle-orm';
import type { Queue } from 'bullmq';
import type { EventHandler, SheetRead } from '@ph/shared';
import { sheetProj } from './db/schema.js';
import { enqueueScore } from './jobs.js';
import { latestDoneVersion } from './keys.js';

export function handlers(queue: Queue): Record<string, EventHandler> {
  return {
    /**
     * A sheet is read once; a repeat delivery changes nothing. A sheet read after a finished key-set is scored against it.
     * A different sheet for a candidate who already has one (a misread id, a re-printed sheet) is never dropped silently:
     * it throws, so the consumer retries and then parks it in the DLQ with an alert for review.
     */
    'sheet.read': async (p: SheetRead, _env, tx) => {
      const [owner] = await tx.select({ sheetId: sheetProj.sheetId }).from(sheetProj).where(eq(sheetProj.candidateId, p.candidateId));
      if (owner && owner.sheetId !== p.sheetId) throw new Error(`sheet_conflict: candidate ${p.candidateId} already has sheet ${owner.sheetId}; got ${p.sheetId}`);
      await tx
        .insert(sheetProj)
        .values({ sheetId: p.sheetId, candidateId: p.candidateId, shift: p.shift, responses: p.responses, imageKey: p.imageKey, imageSha256: p.imageSha256 })
        .onConflictDoNothing({ target: sheetProj.sheetId });
      const done = await latestDoneVersion(tx);
      if (done !== undefined) await enqueueScore(queue, p.sheetId, done);
    },
  };
}
