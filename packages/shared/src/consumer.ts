import type { Redis } from 'ioredis';
import type { Db, Tx } from './db.js';
import { runWithContext } from './context.js';
import type { EventEnvelope } from './envelope.js';
import { parseEvent } from './events.js';
import { logger } from './logger.js';
import type { InboxTable } from './outbox.js';

export type EventHandler = (payload: any, envelope: EventEnvelope, tx: Tx) => Promise<void>;

export interface ConsumerOptions {
  db: Db;
  inbox: InboxTable;
  redis: Redis;
  group: string;
  consumerName: string;
  streams: string[];
  handlers: Record<string, EventHandler>;
  batchSize?: number;
  maxDeliveries?: number;
  claimIdleMs?: number;
  /** Read the stream from the beginning when the group is first created (default: env CONSUME_FROM_START). */
  fromStart?: boolean;
}

export const DLQ_STREAM = 'events:dlq';

type Message = { stream: string; id: string; raw: string };

/**
 * Idempotent stream consumer: each event's effect and its inbox row commit in one transaction,
 * so duplicates, redeliveries and replays are applied once. Poison messages go to the DLQ after maxDeliveries.
 */
export function startConsumer(options: ConsumerOptions): { stop(): Promise<void> } {
  const { db, inbox, redis, group, consumerName, streams, handlers } = options;
  const batchSize = options.batchSize ?? 200;
  const maxDeliveries = options.maxDeliveries ?? 5;
  const claimIdleMs = options.claimIdleMs ?? 30_000;
  const fromStart = options.fromStart ?? process.env.CONSUME_FROM_START === 'true';
  const reader = redis.duplicate();
  let running = true;
  let lastClaim = 0;

  async function ensureGroups() {
    for (const stream of streams) {
      try {
        await redis.xgroup('CREATE', stream, group, fromStart ? '0' : '$', 'MKSTREAM');
      } catch (err) {
        if (!String(err).includes('BUSYGROUP')) throw err;
      }
    }
  }

  async function deadLetter(m: Message, error: string) {
    await redis.xadd(DLQ_STREAM, '*', 'env', m.raw, 'group', group, 'stream', m.stream, 'error', error);
    await redis.xack(m.stream, group, m.id);
    await redis.hdel(`deliveries:${group}`, m.id);
    logger.error({ alert: true, group, stream: m.stream, messageId: m.id, error }, 'event dead-lettered');
  }

  async function apply(tx: Tx, envelope: EventEnvelope, payload: unknown) {
    const handler = handlers[envelope.type];
    if (!handler) return;
    const inserted = await tx.insert(inbox).values({ consumer: group, eventId: envelope.eventId }).onConflictDoNothing().returning();
    if (inserted.length === 0) return;
    await runWithContext({ correlationId: envelope.correlationId, causationId: envelope.eventId }, () => handler(payload, envelope, tx));
  }

  async function processBatch(messages: Message[]) {
    const ready: Array<{ m: Message; envelope: EventEnvelope; payload: unknown }> = [];
    for (const m of messages) {
      let raw: unknown;
      try {
        raw = JSON.parse(m.raw);
      } catch {
        await deadLetter(m, 'unparseable JSON');
        continue;
      }
      const parsed = parseEvent(raw);
      if (parsed.kind === 'ok') ready.push({ m, envelope: parsed.envelope, payload: parsed.payload });
      else if (parsed.kind === 'unknown-type') await redis.xack(m.stream, group, m.id);
      else await deadLetter(m, parsed.kind === 'invalid' ? `invalid: ${parsed.error}` : 'newer-version');
    }
    if (ready.length === 0) return;
    try {
      await db.transaction(async (tx) => {
        for (const r of ready) await apply(tx, r.envelope, r.payload);
      });
      await ackAll(ready.map((r) => r.m));
    } catch {
      // isolate the failing message(s): retry one per transaction
      for (const r of ready) {
        try {
          await db.transaction((tx) => apply(tx, r.envelope, r.payload));
          await ackAll([r.m]);
        } catch (err) {
          const deliveries = await redis.hincrby(`deliveries:${group}`, r.m.id, 1);
          await redis.expire(`deliveries:${group}`, 86_400);
          logger.warn({ err, deliveries, eventId: r.envelope.eventId, type: r.envelope.type }, 'event handler failed');
          if (deliveries >= maxDeliveries) await deadLetter(r.m, String((err as Error)?.message ?? err));
        }
      }
    }
  }

  async function ackAll(messages: Message[]) {
    const pipeline = redis.pipeline();
    for (const m of messages) pipeline.xack(m.stream, group, m.id);
    await pipeline.exec();
  }

  async function claimIdle(): Promise<Message[]> {
    const claimed: Message[] = [];
    for (const stream of streams) {
      const res = (await redis.xautoclaim(stream, group, consumerName, claimIdleMs, '0-0', 'COUNT', batchSize)) as [string, Array<[string, string[]] | null>];
      for (const entry of res[1] ?? []) if (entry) claimed.push(toMessage(stream, entry));
    }
    return claimed;
  }

  const loop = (async () => {
    await ensureGroups();
    while (running) {
      try {
        if (Date.now() - lastClaim >= Math.min(10_000, claimIdleMs)) {
          lastClaim = Date.now();
          const claimed = await claimIdle();
          if (claimed.length) await processBatch(claimed);
        }
        const res = (await reader.xreadgroup(
          'GROUP', group, consumerName, 'COUNT', batchSize, 'BLOCK', 500, 'STREAMS', ...streams, ...streams.map(() => '>'),
        )) as Array<[string, Array<[string, string[]]>]> | null;
        for (const [stream, entries] of res ?? []) await processBatch(entries.map((e) => toMessage(stream, e)));
      } catch (err) {
        if (!running) break;
        logger.warn({ err, group }, 'consumer loop error; retrying');
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  })();

  return {
    async stop() {
      running = false;
      await loop;
      reader.disconnect();
    },
  };
}

function toMessage(stream: string, [id, fields]: [string, string[]]): Message {
  const i = fields.indexOf('env');
  return { stream, id, raw: i >= 0 ? (fields[i + 1] ?? '') : '' };
}
