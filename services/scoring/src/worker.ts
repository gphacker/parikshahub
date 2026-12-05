import type { Redis } from 'ioredis';
import type { Queue } from 'bullmq';
import { createWorker, QUEUES, redisConnection, type Clock, type Db } from '@ph/shared';
import { DEFAULT_CHUNK_SIZE, planRun, processChunk, processNormalise, processScore } from './recompute.js';

export const WORKER_NAME = 'scoring-worker';
const DEFAULT_CONCURRENCY = 4;

export interface WorkerOptions {
  concurrency?: number;
  chunkSize?: number;
  exit?: (code: number) => unknown;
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
    },
  );
  return {
    async stop() {
      await worker.close();
      connection.disconnect();
    },
  };
}
