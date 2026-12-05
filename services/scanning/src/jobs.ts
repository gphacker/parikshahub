import type { Queue } from 'bullmq';
import { enqueue } from '@ph/shared';

export const readJobId = (sheetId: string, sha256: string) => `read:${sheetId}:${sha256}`;

export function enqueueRead(queue: Queue, sheetId: string, sha256: string): Promise<void> {
  return enqueue(queue, 'read', { sheetId, sha256 }, { jobId: readJobId(sheetId, sha256) });
}
