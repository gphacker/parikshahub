import { asc, inArray, isNull, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Db } from './db.js';
import { logger } from './logger.js';
import type { OutboxTable } from './outbox.js';

interface RelayOptions {
  db: Db;
  outbox: OutboxTable;
  redis: Redis;
  batchSize?: number;
  intervalMs?: number;
}

/**
 * Publishes one batch of unpublished outbox rows to Redis Streams, in id order.
 * At-least-once: a crash after XADD and before the update republishes; consumers dedupe by eventId.
 */
export async function relayOnce({ db, outbox, redis, batchSize = 500 }: RelayOptions): Promise<number> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(outbox)
      .where(isNull(outbox.publishedAt))
      .orderBy(asc(outbox.id))
      .limit(batchSize)
      .for('update', { skipLocked: true });
    if (rows.length === 0) return 0;
    const pipeline = redis.multi();
    for (const row of rows) pipeline.xadd(row.stream, '*', 'env', JSON.stringify(row.envelope));
    const results = await pipeline.exec();
    const failed = results?.find(([err]) => err);
    if (!results || failed) throw failed?.[0] ?? new Error('redis transaction aborted');
    await tx
      .update(outbox)
      .set({ publishedAt: sql`now()` })
      .where(inArray(outbox.id, rows.map((r) => r.id)));
    return rows.length;
  });
}

export function startRelay(options: RelayOptions): { stop(): Promise<void> } {
  const { batchSize = 500, intervalMs = 100 } = options;
  let running = true;
  let backoffMs = 0;
  const loop = (async () => {
    while (running) {
      try {
        const published = await relayOnce({ ...options, batchSize });
        backoffMs = 0;
        if (published < batchSize) await sleep(intervalMs);
      } catch (err) {
        backoffMs = Math.min(5000, backoffMs ? backoffMs * 2 : 100);
        logger.warn({ err, backoffMs }, 'outbox relay failed; backing off');
        await sleep(backoffMs);
      }
    }
  })();
  return {
    async stop() {
      running = false;
      await loop;
    },
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
