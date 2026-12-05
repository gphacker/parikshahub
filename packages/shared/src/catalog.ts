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
