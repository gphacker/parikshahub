import { Redis } from 'ioredis';
import { UnrecoverableError, type Job } from 'bullmq';
import { afterAll, describe, expect, it } from 'vitest';
import { createQueue, createWorker, enqueue, redisConnection, retryFailed, setFault } from '@ph/shared';

const connection = redisConnection();
const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379');
const unique = () => `test-q-${Math.random().toString(36).slice(2)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => Promise<boolean> | boolean, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(50);
  }
  throw new Error('condition not reached');
}

afterAll(() => {
  connection.disconnect();
  redis.disconnect();
});

describe('queues', () => {
  it('ignores a second job with the same jobId', async () => {
    const q = createQueue(unique(), connection);
    await enqueue(q, 'card', { a: 1 }, { jobId: 'card:A1:1:1' });
    await enqueue(q, 'card', { a: 1 }, { jobId: 'card:A1:1:1' });
    const counts = await q.getJobCounts('waiting', 'delayed', 'active');
    expect(counts.waiting + counts.delayed + counts.active).toBe(1);
    await q.obliterate({ force: true });
    await q.close();
  });

  it('retryFailed puts a dead-lettered job back so its jobId runs again', async () => {
    const name = unique();
    const q = createQueue(name, connection);
    let attempts = 0;
    const w = createWorker(name, async () => {
      attempts++;
      if (attempts === 1) throw new UnrecoverableError('storage outage');
    }, { workerName: 'w-revive', connection, redis });
    await enqueue(q, 'card', {}, { jobId: 'card:A1:1:1' });
    await until(async () => (await q.getJobCounts('failed')).failed === 1);
    await enqueue(q, 'card', {}, { jobId: 'card:A1:1:1' }); // ignored by BullMQ: the id sits in the failed set
    expect(await retryFailed(q)).toBe(1);
    await until(async () => (await q.getJobCounts('completed')).completed === 1);
    expect(attempts).toBe(2);
    await w.close();
    await q.obliterate({ force: true });
    await q.close();
  });

  it('calls onExhausted once a job has no attempts left', async () => {
    const name = unique();
    const q = createQueue(name, connection);
    const exhausted: Array<[string, string]> = [];
    const w = createWorker(name, async () => {
      throw new UnrecoverableError('corrupt input');
    }, { workerName: 'w-exhaust', connection, redis, onExhausted: async (job, err) => void exhausted.push([job.name, err.message]) });
    await enqueue(q, 'chunk', {}, { jobId: 'chunk:r1:0' });
    await until(() => exhausted.length === 1);
    expect(exhausted).toEqual([['chunk', 'corrupt input']]);
    await w.close();
    await q.obliterate({ force: true });
    await q.close();
  });

  it('does not retry an unrecoverable job', async () => {
    const name = unique();
    const q = createQueue(name, connection);
    let attempts = 0;
    const w = createWorker(name, async () => {
      attempts++;
      throw new UnrecoverableError('corrupt input');
    }, { workerName: 'w-unrec', connection, redis });
    await enqueue(q, 'x', {}, { jobId: 'only' });
    await until(async () => (await q.getJobCounts('failed')).failed === 1);
    expect(attempts).toBe(1);
    await w.close();
    await q.obliterate({ force: true });
    await q.close();
  });

  it('crashes the worker on the job after N and the job is re-processed by a fresh worker', async () => {
    const name = unique();
    const q = createQueue(name, connection);
    const processed: string[] = [];
    let crashes = 0;
    const workerOpts = { lockDuration: 1000, stalledInterval: 1000 };
    let first: ReturnType<typeof createWorker> | undefined;
    first = createWorker(name, async (job: Job) => void processed.push(job.id!), {
      workerName: 'w-crash',
      connection,
      redis,
      workerOpts,
      exit: () => {
        crashes++;
        void first!.close(true); // simulate the process dying mid-job: lock is never released
        return new Promise<never>(() => {});
      },
    });
    await setFault(redis, 'w-crash', 2);
    for (const id of ['j1', 'j2', 'j3']) await enqueue(q, 'x', {}, { jobId: id });
    await until(() => crashes === 1);
    expect(processed).toEqual(['j1', 'j2']);
    expect(await redis.get('fault:w-crash:crashAfterN')).toBeNull();
    const second = createWorker(name, async (job: Job) => void processed.push(job.id!), { workerName: 'w-crash', connection, redis, workerOpts });
    await until(() => processed.includes('j3'), 20_000);
    expect(processed).toEqual(['j1', 'j2', 'j3']);
    await second.close();
    await q.obliterate({ force: true });
    await q.close();
  });
});
