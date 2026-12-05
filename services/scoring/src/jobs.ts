import type { Queue } from 'bullmq';
import { enqueue, enqueueBulk } from '@ph/shared';

/** Every scoring job id is derived from what it does, so re-enqueueing (reconciler, retries) never duplicates work. */
export const jobIds = {
  plan: (runId: string) => `plan:${runId}`,
  chunk: (runId: string, i: number) => `chunk:${runId}:${i}`,
  normalise: (runId: string) => `normalise:${runId}`,
  score: (sheetId: string, version: number) => `score:${sheetId}:${version}`,
};

export const enqueuePlan = (q: Queue, runId: string) => enqueue(q, 'plan', { runId }, { jobId: jobIds.plan(runId) });
export const enqueueNormalise = (q: Queue, runId: string) => enqueue(q, 'normalise', { runId }, { jobId: jobIds.normalise(runId) });
export const enqueueScore = (q: Queue, sheetId: string, version: number) => enqueue(q, 'score', { sheetId, version }, { jobId: jobIds.score(sheetId, version) });

export async function enqueueChunks(q: Queue, runId: string, indexes: number[]): Promise<void> {
  for (let i = 0; i < indexes.length; i += 1000) {
    await enqueueBulk(
      q,
      indexes.slice(i, i + 1000).map((chunkIndex) => ({ name: 'chunk', data: { runId, chunkIndex }, jobId: jobIds.chunk(runId, chunkIndex) })),
    );
  }
}
