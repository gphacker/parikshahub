import { sql } from 'drizzle-orm';
import { boolean, date, integer, pgSchema, text, timestamp } from 'drizzle-orm/pg-core';
import { outboxTables } from '@ph/shared';

export const registration = pgSchema('registration');
export const applicantSeq = registration.sequence('applicant_seq', { startWith: 1 });

export const applicant = registration.table('applicant', {
  applicantId: text('applicant_id')
    .primaryKey()
    .default(sql`'A' || lpad(nextval('registration.applicant_seq')::text, 7, '0')`),
  name: text('name').notNull(),
  dob: date('dob', { mode: 'string' }).notNull(),
  districtPrefs: text('district_prefs').array().notNull(),
  needsGroundFloor: boolean('needs_ground_floor').notNull(),
  needsScribe: boolean('needs_scribe').notNull(),
  waiverEligible: boolean('waiver_eligible').notNull(),
  appliedAt: timestamp('applied_at', { withTimezone: true, mode: 'string' }).notNull(),
  photoKey: text('photo_key').notNull(),
  photoVersion: integer('photo_version').notNull(),
});

/** Staff accounts (ops, board admin, hubs, departments). Candidates log in with application number + date of birth. */
export const account = registration.table('account', {
  username: text('username').primaryKey(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').notNull(),
  subject: text('subject').notNull(),
});

export const { outbox, inbox } = outboxTables(registration);
