import { bigserial, index, integer, pgSchema, primaryKey, smallint, text, timestamp } from 'drizzle-orm/pg-core';
import { outboxTables } from '@ph/shared';

export const scanning = pgSchema('scanning');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'string' });

export const batch = scanning.table('batch', {
  batchId: text('batch_id').primaryKey(),
  hubId: text('hub_id').notNull(),
  manifestCount: integer('manifest_count').notNull(),
  status: text('status', { enum: ['OPEN', 'COMPLETE'] }).notNull(),
  createdAt: ts('created_at').notNull(),
});

export const manifestItem = scanning.table(
  'manifest_item',
  {
    batchId: text('batch_id').notNull(),
    sheetId: text('sheet_id').notNull(),
    sha256: text('sha256').notNull(),
  },
  (t) => [primaryKey({ columns: [t.batchId, t.sheetId] })],
);

export const SHEET_STATUSES = ['RECEIVED', 'READ', 'UNREADABLE', 'CORRUPT'] as const;

/** One row per physical sheet, ever: the first image stored wins; later different images are flagged, not stored. */
export const sheet = scanning.table(
  'sheet',
  {
    sheetId: text('sheet_id').primaryKey(),
    sha256: text('sha256').notNull(),
    objectKey: text('object_key').notNull(),
    firstBatchId: text('first_batch_id').notNull(),
    status: text('status', { enum: SHEET_STATUSES }).notNull(),
    candidateId: text('candidate_id'),
    shift: smallint('shift'),
    responses: text('responses'),
    receivedAt: ts('received_at').notNull(),
  },
  (t) => [index('sheet_status_received').on(t.status, t.receivedAt)],
);

export const OUTCOMES = ['STORED', 'DUPLICATE_SAME', 'DUPLICATE_DIFFERENT'] as const;

export const uploadObservation = scanning.table('upload_observation', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  sheetId: text('sheet_id').notNull(),
  batchId: text('batch_id').notNull(),
  hubId: text('hub_id').notNull(),
  sha256: text('sha256').notNull(),
  outcome: text('outcome', { enum: OUTCOMES }).notNull(),
  at: ts('at').notNull(),
});

export const { outbox, inbox } = outboxTables(scanning);
