import type { Redis } from 'ioredis';
import { logger } from './logger.js';

/**
 * Fault switches let the scenario runner kill a worker mid-job without a Docker socket.
 * `fault:<worker>:crashAfterN = N` → the (N+1)th job a worker of that kind starts crashes the process.
 */
const counters = new Map<string, number>();
const key = (workerName: string) => `fault:${workerName}:crashAfterN`;

export async function setFault(redis: Redis, workerName: string, crashAfterN: number | null): Promise<void> {
  if (crashAfterN === null) await redis.del(key(workerName));
  else await redis.set(key(workerName), String(crashAfterN));
}

export async function beforeJob(redis: Redis, workerName: string, exit: (code: number) => unknown = process.exit): Promise<void> {
  const armed = await redis.get(key(workerName));
  if (armed === null) {
    counters.delete(workerName);
    return;
  }
  const seen = counters.get(workerName) ?? 0;
  if (seen >= Number(armed)) {
    if ((await redis.del(key(workerName))) === 0) return; // another process already took this fault
    counters.delete(workerName);
    logger.error({ alert: true, workerName, after: seen }, 'fault: crashing worker mid-job');
    await exit(137);
    return;
  }
  counters.set(workerName, seen + 1);
}
