import { eq } from 'drizzle-orm';
import type { Express } from 'express';
import { z } from 'zod';
import {
  DISTRICTS,
  enqueueEvents,
  guard,
  HttpError,
  makeEnvelope,
  putObject,
  signToken,
  STREAMS,
  type ApplicantRegistered,
  type Clock,
  type Db,
  type Role,
} from '@ph/shared';
import { account, applicant, outbox } from './db/schema.js';
import { PHOTO_BUCKET, placeholderPhoto, SHARED_PLACEHOLDER_KEY } from './photos.js';
import { safeEqual, verifyPassword } from './passwords.js';

const district = z.enum(DISTRICTS as [string, ...string[]]);
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), 'invalid date');

const applicantInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    dob: isoDate,
    districtPrefs: z.tuple([district, district, district]).refine((p) => new Set(p).size === 3, 'district preferences must be distinct'),
    needsGroundFloor: z.boolean().default(false),
    needsScribe: z.boolean().default(false),
    waiverEligible: z.boolean().default(false),
  })
  .refine((a) => !a.needsScribe || a.needsGroundFloor, 'a scribe seat is a ground-floor seat: needsScribe requires needsGroundFloor');

const bulkInput = z.object({
  applicants: z.array(applicantInput.and(z.object({ appliedAt: z.string().datetime() }))).min(1).max(5000),
});

type ApplicantRow = typeof applicant.$inferSelect;

function toEvent(row: ApplicantRow): ApplicantRegistered {
  return {
    applicantId: row.applicantId,
    name: row.name,
    dob: row.dob,
    districtPrefs: row.districtPrefs as [string, string, string],
    needsGroundFloor: row.needsGroundFloor,
    needsScribe: row.needsScribe,
    waiverEligible: row.waiverEligible,
    appliedAt: new Date(row.appliedAt).toISOString(),
    photo: { key: row.photoKey, version: row.photoVersion },
  };
}

export function registerRoutes(app: Express, { db, clock }: { db: Db; clock: Clock }) {
  app.post('/auth/login', guard.public, async (req, res) => {
    const { username, password } = z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(128) }).parse(req.body);
    let claims: { sub: string; role: Role } | undefined;
    if (/^A\d{7}$/.test(username)) {
      const [row] = await db.select({ dob: applicant.dob }).from(applicant).where(eq(applicant.applicantId, username));
      if (row && safeEqual(row.dob, password)) claims = { sub: username, role: 'candidate' };
    } else {
      const [row] = await db.select().from(account).where(eq(account.username, username));
      if (row && (await verifyPassword(password, row.passwordHash))) claims = { sub: row.subject, role: row.role as Role };
    }
    if (!claims) throw new HttpError(401, 'invalid_credentials');
    res.json({ token: await signToken(claims), role: claims.role, subject: claims.sub });
  });

  app.post('/applicants', guard.public, async (req, res) => {
    const input = applicantInput.parse(req.body);
    const row = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(applicant)
        .values({ ...input, appliedAt: clock.now().toISOString(), photoKey: 'pending', photoVersion: 1 })
        .returning();
      const photoKey = `${created!.applicantId}/1.png`;
      await putObject(PHOTO_BUCKET, photoKey, placeholderPhoto(created!.applicantId), 'image/png');
      const [withPhoto] = await tx.update(applicant).set({ photoKey }).where(eq(applicant.applicantId, created!.applicantId)).returning();
      await enqueueEvents(tx, outbox, [
        { stream: STREAMS.registration, envelope: makeEnvelope('applicant.registered', 1, withPhoto!.applicantId, toEvent(withPhoto!), clock) },
      ]);
      return withPhoto!;
    });
    res.status(201).json({ applicantId: row.applicantId });
  });

  /** Demo/scenario seeding: up to 5,000 applicants per call with explicit application times. */
  app.post('/admin/applicants/bulk', guard.role('ops'), async (req, res) => {
    const { applicants } = bulkInput.parse(req.body);
    const rows = await db.transaction(async (tx) => {
      const created = await tx
        .insert(applicant)
        .values(applicants.map((a) => ({ ...a, photoKey: SHARED_PLACEHOLDER_KEY, photoVersion: 1 })))
        .returning();
      await enqueueEvents(
        tx,
        outbox,
        created.map((r) => ({ stream: STREAMS.registration, envelope: makeEnvelope('applicant.registered', 1, r.applicantId, toEvent(r), clock) })),
      );
      return created;
    });
    res.status(201).json({ applicantIds: rows.map((r) => r.applicantId) });
  });
}
