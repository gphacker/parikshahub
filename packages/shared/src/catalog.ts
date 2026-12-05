import { z } from 'zod';
import { defineEvent } from './events.js';

/** Every event exchanged between services. Shapes and versions are documented in docs/events.md. */
export const DISTRICTS = Array.from({ length: 30 }, (_, i) => `D${String(i + 1).padStart(2, '0')}`);
export const STREAMS = {
  registration: 'events:registration',
  payments: 'events:payments',
  allocation: 'events:allocation',
  admitCards: 'events:admitcards',
  scanning: 'events:scanning',
  scoring: 'events:scoring',
} as const;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const applicantRegisteredV1 = z.object({
  applicantId: z.string(),
  name: z.string(),
  dob: isoDate,
  districtPrefs: z.tuple([z.string(), z.string(), z.string()]),
  needsGroundFloor: z.boolean(),
  needsScribe: z.boolean(),
  waiverEligible: z.boolean(),
  appliedAt: z.string(),
  photo: z.object({ key: z.string(), version: z.number().int().positive() }),
});
export type ApplicantRegistered = z.infer<typeof applicantRegisteredV1>;
defineEvent({ type: 'applicant.registered', versions: { 1: applicantRegisteredV1 } });

export const feePaidV1 = z.object({ applicantId: z.string(), intentId: z.string(), amountPaise: z.number().int(), paidAt: z.string() });
export type FeePaid = z.infer<typeof feePaidV1>;
defineEvent({ type: 'fee.paid', versions: { 1: feePaidV1 } });

export const feeWaivedV1 = z.object({ applicantId: z.string(), waivedAt: z.string() });
export type FeeWaived = z.infer<typeof feeWaivedV1>;
defineEvent({ type: 'fee.waived', versions: { 1: feeWaivedV1 } });

export const seatV1 = z.object({
  applicantId: z.string(),
  centreId: z.string(),
  centreCode: z.string(),
  districtId: z.string(),
  shift: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  seatNo: z.number().int().positive(),
});
export type Seat = z.infer<typeof seatV1>;

/** Seats of one finalised allocation, in chunks of at most 5,000 ordered by (centreId, shift, seatNo). */
export const seatsAssignedV1 = z.object({
  runId: z.string().uuid(),
  allocationVersion: z.number().int().positive(),
  chunkIndex: z.number().int().nonnegative(),
  chunkCount: z.number().int().positive(),
  seats: z.array(seatV1),
  chunkHash: z.string(),
});
export type SeatsAssigned = z.infer<typeof seatsAssignedV1>;
defineEvent({ type: 'allocation.seats_assigned', versions: { 1: seatsAssignedV1 } });

/** Emitted after every seats_assigned chunk of the run: consumers can check they hold seatCount seats. */
export const allocationFinalisedV1 = z.object({
  runId: z.string().uuid(),
  allocationVersion: z.number().int().positive(),
  seatCount: z.number().int().nonnegative(),
  outputHash: z.string(),
});
export type AllocationFinalised = z.infer<typeof allocationFinalisedV1>;
defineEvent({ type: 'allocation.finalised', versions: { 1: allocationFinalisedV1 } });
