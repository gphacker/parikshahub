import { sql } from 'drizzle-orm';
import { boolean, integer, jsonb, numeric, pgSchema, primaryKey, serial, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { outboxTables } from '@ph/shared';

export const scoring = pgSchema('scoring');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'string' });

export const KEY_KINDS = ['PROVISIONAL', 'REVISED', 'FINAL'] as const;
export type KeyKind = (typeof KEY_KINDS)[number];

export const keySetVersion = scoring.table(
  'key_set_version',
  {
    version: integer('version').primaryKey(),
    kind: text('kind', { enum: KEY_KINDS }).notNull(),
    reason: text('reason').notNull(),
    publishedAt: ts('published_at').notNull(),
  },
  // only one FINAL key may ever be published
  (t) => [uniqueIndex('key_set_one_final').on(t.kind).where(sql`kind = 'FINAL'`)],
);

export const keyItem = scoring.table(
  'key_item',
  {
    version: integer('version').notNull(),
    shift: smallint('shift').notNull(),
    qNo: smallint('q_no').notNull(),
    correct: text('correct').array().notNull(),
    dropped: boolean('dropped').notNull(),
  },
  (t) => [primaryKey({ columns: [t.version, t.shift, t.qNo] })],
);

export const sheetProj = scoring.table('sheet_proj', {
  sheetId: text('sheet_id').primaryKey(),
  candidateId: text('candidate_id').notNull().unique(),
  shift: smallint('shift').notNull(),
  responses: text('responses').notNull(),
  imageKey: text('image_key').notNull(),
  imageSha256: text('image_sha256').notNull(),
});

export const score = scoring.table(
  'score',
  {
    sheetId: text('sheet_id').notNull(),
    keySetVersion: integer('key_set_version').notNull(),
    rawQuarters: integer('raw_quarters').notNull(),
    correct: smallint('correct').notNull(),
    wrong: smallint('wrong').notNull(),
    blank: smallint('blank').notNull(),
    imageKey: text('image_key').notNull(),
    imageSha256: text('image_sha256').notNull(),
    scoredAt: ts('scored_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.keySetVersion, t.sheetId] })],
);

export const RUN_STATUSES = ['PLANNED', 'RESCORING', 'NORMALISING', 'DONE', 'FAILED'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const recomputeRun = scoring.table('recompute_run', {
  runId: uuid('run_id').primaryKey(),
  keySetVersion: integer('key_set_version').notNull().unique(),
  status: text('status', { enum: RUN_STATUSES }).notNull(),
  reason: text('reason'),
  chunkCount: integer('chunk_count'),
  createdAt: ts('created_at').notNull(),
});

export const recomputeChunk = scoring.table(
  'recompute_chunk',
  {
    runId: uuid('run_id').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    shift: smallint('shift').notNull(),
    firstSheetId: text('first_sheet_id').notNull(),
    lastSheetId: text('last_sheet_id').notNull(),
    status: text('status', { enum: ['PENDING', 'DONE'] }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.chunkIndex] })],
);

export const normalisationVersion = scoring.table('normalisation_version', {
  version: serial('version').primaryKey(),
  keySetVersion: integer('key_set_version').notNull().unique(),
  stats: jsonb('stats').notNull(),
  inputCount: integer('input_count').notNull(),
  createdAt: ts('created_at').notNull(),
});

export const normalisedMark = scoring.table(
  'normalised_mark',
  {
    candidateId: text('candidate_id').notNull(),
    normalisationVersion: integer('normalisation_version').notNull(),
    keySetVersion: integer('key_set_version').notNull(),
    sheetId: text('sheet_id').notNull(),
    normalised: numeric('normalised', { precision: 8, scale: 2 }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.candidateId, t.normalisationVersion] })],
);

export const { outbox, inbox } = outboxTables(scoring);
