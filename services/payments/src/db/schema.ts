import { sql } from 'drizzle-orm';
import { bigserial, integer, jsonb, pgSchema, text, timestamp, unique, uniqueIndex, uuid, check } from 'drizzle-orm/pg-core';
import { outboxTables } from '@ph/shared';

export const payments = pgSchema('payments');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const FEE_PAISE = 50_000;

export const feeAccount = payments.table('fee_account', {
  applicantId: text('applicant_id').primaryKey(),
  status: text('status', { enum: ['UNPAID', 'PAID', 'WAIVED'] }).notNull(),
  updatedAt: ts('updated_at').notNull(),
});

export const intent = payments.table(
  'intent',
  {
    intentId: uuid('intent_id').primaryKey(),
    applicantId: text('applicant_id').notNull(),
    status: text('status', { enum: ['PENDING', 'CALLBACK_RECEIVED', 'PAID', 'EXPIRED'] }).notNull(),
    amountPaise: integer('amount_paise').notNull(),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    // at most one open payment attempt per applicant
    uniqueIndex('intent_one_open_per_applicant').on(t.applicantId).where(sql`status IN ('PENDING', 'CALLBACK_RECEIVED')`),
    check('intent_amount_is_fee', sql`amount_paise = 50000`),
  ],
);

/** Invariant 1 in the database: the primary key allows one captured exam fee per applicant, ever. */
export const capture = payments.table('capture', {
  applicantId: text('applicant_id').primaryKey(),
  intentId: uuid('intent_id').notNull().unique(),
  gatewayTxnId: text('gateway_txn_id').notNull().unique(),
  capturedAt: ts('captured_at').notNull(),
});

export const rawCallback = payments.table(
  'raw_callback',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    orderId: text('order_id').notNull(),
    gatewayTxnId: text('gateway_txn_id').notNull(),
    bodySha256: text('body_sha256').notNull(),
    receivedAt: ts('received_at').notNull(),
  },
  (t) => [unique('raw_callback_once').on(t.gatewayTxnId, t.bodySha256)],
);

export const alarm = payments.table('alarm', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  kind: text('kind').notNull(),
  detail: jsonb('detail').notNull(),
  createdAt: ts('created_at').notNull(),
});

export const { outbox, inbox } = outboxTables(payments);
