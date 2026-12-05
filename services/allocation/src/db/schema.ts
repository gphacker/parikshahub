import { sql } from 'drizzle-orm';
import { boolean, check, integer, jsonb, pgSchema, primaryKey, smallint, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { outboxTables } from '@ph/shared';

export const allocation = pgSchema('allocation');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'string' });

export const EXAM_ID = 'EXAM-2026';

/** What allocation knows about each applicant; each upstream event fills only its own columns. */
export const applicantProj = allocation.table('applicant_proj', {
  applicantId: text('applicant_id').primaryKey(),
  appliedAt: ts('applied_at'),
  prefs: text('prefs').array(),
  needsGroundFloor: boolean('needs_ground_floor').notNull().default(false),
  needsScribe: boolean('needs_scribe').notNull().default(false),
  registered: boolean('registered').notNull().default(false),
  feeOk: boolean('fee_ok').notNull().default(false),
});

export const centreShift = allocation.table(
  'centre_shift',
  {
    centreId: text('centre_id').notNull(),
    shift: smallint('shift').notNull(),
    centreCode: text('centre_code').notNull(),
    districtId: text('district_id').notNull(),
    capacity: integer('capacity').notNull(),
    groundFloorCapacity: integer('ground_floor_capacity').notNull(),
    scribeCapacity: integer('scribe_capacity').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.centreId, t.shift] }),
    check('centre_shift_tiers', sql`0 <= scribe_capacity AND scribe_capacity <= ground_floor_capacity AND ground_floor_capacity <= capacity`),
  ],
);

export const districtNearest = allocation.table('district_nearest', {
  districtId: text('district_id').primaryKey(),
  nearest: text('nearest').array().notNull(),
});

export const RUN_MODES = ['FINALISE', 'VERIFY'] as const;
export const RUN_STATUSES = ['QUEUED', 'RUNNING', 'WRITTEN', 'FINALISED', 'VERIFIED', 'FAILED'] as const;

export const run = allocation.table('run', {
  runId: uuid('run_id').primaryKey(),
  mode: text('mode', { enum: RUN_MODES }).notNull(),
  status: text('status', { enum: RUN_STATUSES }).notNull(),
  inputHash: text('input_hash'),
  outputHash: text('output_hash'),
  applicantCount: integer('applicant_count'),
  reasons: jsonb('reasons').$type<string[]>(),
  allocationVersion: integer('allocation_version'),
  createdAt: ts('created_at').notNull(),
});

/** Capacity and needs are copied onto each seat so the database itself rejects an over-full or wrong-tier seat. */
export const seat = allocation.table(
  'seat',
  {
    runId: uuid('run_id').notNull(),
    applicantId: text('applicant_id').notNull(),
    centreId: text('centre_id').notNull(),
    centreCode: text('centre_code').notNull(),
    districtId: text('district_id').notNull(),
    shift: smallint('shift').notNull(),
    seatNo: integer('seat_no').notNull(),
    capacity: integer('capacity').notNull(),
    groundFloorCapacity: integer('ground_floor_capacity').notNull(),
    scribeCapacity: integer('scribe_capacity').notNull(),
    needsGroundFloor: boolean('needs_ground_floor').notNull(),
    needsScribe: boolean('needs_scribe').notNull(),
    viaFallback: boolean('via_fallback').notNull(),
  },
  (t) => [
    unique('seat_one_per_applicant').on(t.runId, t.applicantId),
    unique('seat_unique_number').on(t.runId, t.centreId, t.shift, t.seatNo),
    check('seat_within_capacity', sql`seat_no BETWEEN 1 AND capacity`),
    check('seat_ground_floor_need', sql`NOT needs_ground_floor OR seat_no <= ground_floor_capacity`),
    check('seat_scribe_need', sql`NOT needs_scribe OR seat_no <= scribe_capacity`),
  ],
);

export const activeAllocation = allocation.table('active_allocation', {
  examId: text('exam_id').primaryKey().default(EXAM_ID),
  runId: uuid('run_id').notNull(),
  allocationVersion: integer('allocation_version').notNull(),
});

export const { outbox, inbox } = outboxTables(allocation);
