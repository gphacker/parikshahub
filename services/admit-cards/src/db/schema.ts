import { integer, pgSchema, primaryKey, smallint, text, timestamp, unique, uuid, index } from 'drizzle-orm/pg-core';
import { outboxTables } from '@ph/shared';

export const admitcards = pgSchema('admitcards');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'string' });

export const applicantProj = admitcards.table('applicant_proj', {
  applicantId: text('applicant_id').primaryKey(),
  name: text('name').notNull(),
  dob: text('dob').notNull(),
  photoKey: text('photo_key').notNull(),
  photoVersion: integer('photo_version').notNull(),
});

/** Which seats_assigned chunks of an allocation version have arrived (any order, duplicates ignored). */
export const seatChunk = admitcards.table(
  'seat_chunk',
  {
    allocationVersion: integer('allocation_version').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    chunkCount: integer('chunk_count').notNull(),
    chunkHash: text('chunk_hash').notNull(),
  },
  (t) => [primaryKey({ columns: [t.allocationVersion, t.chunkIndex] })],
);

export const seatProj = admitcards.table(
  'seat_proj',
  {
    allocationVersion: integer('allocation_version').notNull(),
    applicantId: text('applicant_id').notNull(),
    centreId: text('centre_id').notNull(),
    centreCode: text('centre_code').notNull(),
    districtId: text('district_id').notNull(),
    shift: smallint('shift').notNull(),
    seatNo: integer('seat_no').notNull(),
  },
  (t) => [primaryKey({ columns: [t.allocationVersion, t.applicantId] })],
);

export const RUN_STATUSES = ['WAITING_CHUNKS', 'QUEUED', 'COMPLETE'] as const;

/** issued_at (the finalised event's time) is printed on every card of the run, keeping renders deterministic. */
export const generationRun = admitcards.table('generation_run', {
  allocationVersion: integer('allocation_version').primaryKey(),
  expected: integer('expected').notNull(),
  outputHash: text('output_hash').notNull(),
  status: text('status', { enum: RUN_STATUSES }).notNull(),
  issuedAt: ts('issued_at').notNull(),
});

export const CARD_STATUSES = ['PENDING', 'GENERATED', 'INVALIDATED'] as const;

export const admitCard = admitcards.table(
  'admit_card',
  {
    cardId: uuid('card_id').primaryKey(),
    applicantId: text('applicant_id').notNull(),
    allocationVersion: integer('allocation_version').notNull(),
    photoVersion: integer('photo_version').notNull(),
    status: text('status', { enum: CARD_STATUSES }).notNull(),
    objectKey: text('object_key'),
    generatedAt: ts('generated_at'),
  },
  (t) => [
    unique('admit_card_one_per_version').on(t.applicantId, t.allocationVersion, t.photoVersion),
    index('admit_card_version_status').on(t.allocationVersion, t.status),
  ],
);

export const { outbox, inbox } = outboxTables(admitcards);
