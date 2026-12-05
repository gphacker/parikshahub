import type { Ctx } from './ctx.js';
import { waitForAdmitCards } from './scenarios/s04-admit-card-crash.js';
import { seedAndAllocate } from './scenarios/s02-allocation.js';
import { provisionalKey, publishAndWait, revisedKey, uploadAndProject, type Shift } from './scenarios/s10-revised-key.js';

/** The demo candidate's login (documented in the README): applicant id and date of birth. */
export const DEMO_CANDIDATE = 'A0000001';
export const DEMO_DOB = '2000-01-01';
export const DEMO_SCALE = 5000;
const EXAM_ID = 'EXAM-2026';
const BASE_WAIT_MS = 180_000;
const WAIT_MS_PER_APPLICANT = 60;

/**
 * Seeds a demo exam end to end through the public APIs: applicants with fees cleared, a finalised allocation,
 * generated admit cards, uploaded answer sheets, and a provisional then a revised key with marks.
 * Idempotent: does nothing once the exam has an active allocation.
 */
export async function demoSeed(ctx: Ctx): Promise<'seeded' | 'skipped'> {
  const active = await ctx.db.query('SELECT 1 FROM allocation.active_allocation WHERE exam_id = $1', [EXAM_ID]);
  if (active.rows.length) {
    ctx.log.info('demo already seeded: exam has an active allocation');
    return 'skipped';
  }
  const n = ctx.scale;
  const waitMs = BASE_WAIT_MS + n * WAIT_MS_PER_APPLICANT;

  // Tight centres (1.25x applicants, no floor) so seats spread over all three shifts; scoring needs every shift sat.
  const { ids } = await seedAndAllocate(ctx, n, { dob: (i) => (i === 0 ? DEMO_DOB : undefined) }, { minCapacityFactor: 0 });
  if (ids[0] !== DEMO_CANDIDATE) throw new Error(`demo seed expects an empty database: first applicant is ${ids[0]}, not ${DEMO_CANDIDATE}`);
  ctx.log.info({ applicants: ids.length }, 'demo: allocated');

  const version = await waitForAdmitCards(ctx);
  ctx.log.info({ version }, 'demo: admit cards generated');

  // Every seated candidate sits the shift on their admit card.
  const seats = (
    await ctx.db.query<{ applicant_id: string; shift: Shift }>(
      'SELECT s.applicant_id, s.shift FROM allocation.seat s JOIN allocation.active_allocation a ON a.run_id = s.run_id ORDER BY s.applicant_id',
    )
  ).rows;
  const empty = ([1, 2, 3] as const).filter((shift) => !seats.some((s) => s.shift === shift));
  if (empty.length) throw new Error(`demo allocation left shift ${empty.join(', ')} empty; raise --scale`);
  await uploadAndProject(ctx, 'B-DEMO-1', seats.map((s) => ({ candidateId: s.applicant_id, shift: s.shift })), 'A', waitMs);
  ctx.log.info({ sheets: seats.length }, 'demo: sheets uploaded and read');

  await publishAndWait(ctx, 'PROVISIONAL', 'demo: provisional answer key', provisionalKey(), waitMs);
  await publishAndWait(ctx, 'REVISED', 'demo: objections upheld — shift 1 Q1-3 corrected, shift 2 Q42 dropped', revisedKey(), waitMs);
  ctx.log.info('demo: seeded');
  return 'seeded';
}
