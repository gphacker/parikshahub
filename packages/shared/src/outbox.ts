import { sql } from 'drizzle-orm';
import { bigserial, index, jsonb, primaryKey, text, timestamp, uuid, type PgSchema } from 'drizzle-orm/pg-core';
import type { Tx } from './db.js';
import type { EventEnvelope } from './envelope.js';

/**
 * Transactional outbox + consumer inbox, created inside each service's own schema.
 * Outbox rows are kept after publishing: they are the service's event history (used for rebuilds).
 */
export function outboxTables(schema: PgSchema) {
  const outbox = schema.table(
    'outbox',
    {
      id: bigserial('id', { mode: 'number' }).primaryKey(),
      eventId: uuid('event_id').notNull().unique(),
      stream: text('stream').notNull(),
      envelope: jsonb('envelope').$type<EventEnvelope>().notNull(),
      createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
      publishedAt: timestamp('published_at', { withTimezone: true }),
    },
    (t) => [index('outbox_unpublished_idx').on(t.id).where(sql`published_at IS NULL`)],
  );
  const inbox = schema.table(
    'inbox',
    {
      consumer: text('consumer').notNull(),
      eventId: uuid('event_id').notNull(),
      processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [primaryKey({ columns: [t.consumer, t.eventId] })],
  );
  return { outbox, inbox };
}

export type OutboxTable = ReturnType<typeof outboxTables>['outbox'];
export type InboxTable = ReturnType<typeof outboxTables>['inbox'];

/** Must be called inside the same transaction as the state change it announces. */
export async function enqueueEvent(tx: Tx, outbox: OutboxTable, stream: string, envelope: EventEnvelope): Promise<void> {
  await tx.insert(outbox).values({ eventId: envelope.eventId, stream, envelope });
}

export async function enqueueEvents(tx: Tx, outbox: OutboxTable, rows: Array<{ stream: string; envelope: EventEnvelope }>): Promise<void> {
  if (rows.length === 0) return;
  await tx.insert(outbox).values(rows.map((r) => ({ eventId: r.envelope.eventId, stream: r.stream, envelope: r.envelope })));
}
