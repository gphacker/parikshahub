import type { Redis } from 'ioredis';
import type { Queue } from 'bullmq';
import { and, eq, inArray } from 'drizzle-orm';
import { createWorker, logger, QUEUES, redisConnection, type Clock, type Db } from '@ph/shared';
import { recomputeRun } from './db/schema.js';
import { DEFAULT_CHUNK_SIZE, planRun, processChunk, processNormalise, processScore } from './recompute.js';

export const WORKER_NAME = 'scoring-worker';
const DEFAULT_CONCURRENCY = 4;

export interface WorkerOptions {
  concurrency?: number;
  chunkSize?: number;
  exit?: (code: number) => unknown;
}

const RUN_JOBS = new Set(['plan', 'chunk', 'normalise']);

/** A run job that used all its retries ends its run as FAILED with a reason (spec: "FAILED with reason after retries; alert"). */
export async function failRunOnExhausted(db: Db, job: { name: string; data: { runId?: string } }, err: Error): Promise<void> {
  const runId = job.data?.runId;
  if (!RUN_JOBS.has(job.name) || !runId) return;
  const reason = `${job.name}_failed_after_retries: ${err.message}`.slice(0, 500);
  const failed = await db
    .update(recomputeRun)
    .set({ status: 'FAILED', reason })
    .where(and(eq(recomputeRun.runId, runId), inArray(recomputeRun.status, ['PLANNED', 'RESCORING', 'NORMALISING'])))
    .returning({ runId: recomputeRun.runId });
  if (failed.length) logger.error({ alert: true, runId, reason }, 'recompute failed after retries');
}

export function startWorker(deps: { db: Db; clock: Clock; redis: Redis; queue: Queue }, opts: WorkerOptions = {}) {
  const connection = redisConnection();
  const chunkSize = opts.chunkSize ?? Number(process.env.SCORING_CHUNK_SIZE ?? DEFAULT_CHUNK_SIZE);
  const worker = createWorker(
    QUEUES.scoring,
    async (job) => {
      const d = job.data as { runId?: string; chunkIndex?: number; sheetId?: string; version?: number };
      switch (job.name) {
        case 'plan':
          return planRun(deps, d.runId!, chunkSize);
        case 'chunk':
          return processChunk(deps, d.runId!, d.chunkIndex!);
        case 'normalise':
          return processNormalise(deps, d.runId!);
        case 'score':
          return processScore(deps, d.sheetId!, d.version!);
        default:
          throw new Error(`unknown scoring job ${job.name}`);
      }
    },
    {
      workerName: WORKER_NAME,
      connection,
      redis: deps.redis,
      concurrency: opts.concurrency ?? Number(process.env.WORKER_CONCURRENCY ?? DEFAULT_CONCURRENCY),
      exit: opts.exit,
      onExhausted: (job, err) => failRunOnExhausted(deps.db, job, err),
    },
  );
  return {
    async stop() {
      await worker.close();
      connection.disconnect();
    },
  };
}
