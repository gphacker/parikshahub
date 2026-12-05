import { Queue, Worker, type Job, type WorkerOptions } from 'bullmq';
import { Redis } from 'ioredis';
import { currentContext, runWithContext } from './context.js';
import { newId } from './envelope.js';
import { beforeJob } from './faults.js';
import { logger } from './logger.js';

export const QUEUES = {
  allocation: 'allocation',
  admitCards: 'admit-cards',
  sheetIngest: 'sheet-ingest',
  scoring: 'scoring',
} as const;

export interface JobMeta {
  correlationId: string;
  causationId?: string;
}

/** BullMQ needs a connection that never gives up on a request. */
export function redisConnection(url = process.env.REDIS_URL ?? 'redis://redis:6379'): Redis {
  return new Redis(url, { maxRetriesPerRequest: null });
}

export function createQueue(name: string, connection: Redis): Queue {
  return new Queue(name, {
    connection,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: { age: 86_400 },
      removeOnFail: false, // the failed set is this queue's dead-letter store
    },
  });
}

/** BullMQ forbids ':' in custom ids; ids are written as `kind:a:b` in code and stored as `kind.a.b`. */
export const toJobId = (id: string) => id.replaceAll(':', '.');

function meta(): JobMeta {
  const ctx = currentContext();
  return ctx ? { correlationId: ctx.correlationId, ...(ctx.causationId ? { causationId: ctx.causationId } : {}) } : { correlationId: newId() };
}

export async function enqueue<T extends object>(queue: Queue, jobName: string, data: T, opts: { jobId: string; priority?: number }): Promise<void> {
  await queue.add(jobName, { ...data, meta: meta() }, { jobId: toJobId(opts.jobId), ...(opts.priority ? { priority: opts.priority } : {}) });
}

export async function enqueueBulk<T extends object>(queue: Queue, jobs: Array<{ name: string; data: T; jobId: string; priority?: number }>): Promise<void> {
  const m = meta();
  await queue.addBulk(
    jobs.map((j) => ({ name: j.name, data: { ...j.data, meta: m }, opts: { jobId: toJobId(j.jobId), ...(j.priority ? { priority: j.priority } : {}) } })),
  );
}

const RETRY_FAILED_BATCH = 1000;

/**
 * Moves dead-lettered jobs back to waiting. BullMQ ignores `add()` for an id still in the failed set,
 * so reconcilers call this before re-enqueueing, letting work stuck after a transient outage recover.
 */
export async function retryFailed(queue: Queue, limit = RETRY_FAILED_BATCH): Promise<number> {
  const failed = await queue.getFailed(0, limit - 1);
  for (const job of failed) await job.retry('failed');
  if (failed.length) logger.warn({ queue: queue.name, count: failed.length }, 'retrying dead-lettered jobs');
  return failed.length;
}

export interface CreateWorkerOptions {
  workerName: string;
  connection: Redis;
  redis: Redis;
  concurrency?: number;
  workerOpts?: Partial<WorkerOptions>;
  exit?: (code: number) => unknown;
  /** Called once when a job has used all its attempts (or failed unrecoverably). */
  onExhausted?: (job: Job, err: Error) => Promise<void>;
}

export function createWorker(name: string, processor: (job: Job) => Promise<unknown>, options: CreateWorkerOptions): Worker {
  const worker = new Worker(
    name,
    async (job) => {
      const jobMeta: JobMeta = job.data?.meta ?? { correlationId: newId() };
      return runWithContext({ correlationId: jobMeta.correlationId, causationId: job.id }, async () => {
        await beforeJob(options.redis, options.workerName, options.exit);
        return processor(job);
      });
    },
    { connection: options.connection, concurrency: options.concurrency ?? 1, ...options.workerOpts },
  );
  worker.on('failed', (job, err) => {
    const exhausted = !job || job.attemptsMade >= (job.opts.attempts ?? 1) || err.name === 'UnrecoverableError';
    logger[exhausted ? 'error' : 'warn']({ alert: exhausted, queue: name, jobId: job?.id, err }, exhausted ? 'job moved to failed (DLQ)' : 'job failed; will retry');
    if (exhausted && job && options.onExhausted) {
      options.onExhausted(job, err).catch((hookErr) => logger.error({ alert: true, queue: name, jobId: job.id, err: hookErr }, 'onExhausted handler failed'));
    }
  });
  return worker;
}
