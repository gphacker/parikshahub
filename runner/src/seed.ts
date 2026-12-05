import { DISTRICTS } from '@ph/shared';
import { expectStatus } from './client.js';
import type { Ctx } from './ctx.js';

export interface SeedOptions {
  /** Force every applicant's waiver flag (e.g. a scenario that must pay). Default: 5 % waived. */
  waiverEligible?: boolean;
  /** A fixed date of birth for some applicants (the demo candidate's login is documented). */
  dob?: (index: number) => string | undefined;
}

const BULK_CHUNK = 5000;
const APPLIED_FROM_MS = Date.parse('2026-09-01T00:00:00Z');
const DOB_FROM_MS = Date.parse('1990-01-01T00:00:00Z');
const DOB_SPAN_DAYS = 15 * 365;
const DAY_MS = 86_400_000;
const GROUND_FLOOR_RATE = 0.03;
const SCRIBE_RATE_OF_GROUND_FLOOR = 0.01;
const WAIVER_RATE = 0.05;

function pickDistricts(rand: () => number): [string, string, string] {
  const pool = [...DISTRICTS];
  const picked: string[] = [];
  while (picked.length < 3) picked.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]!);
  return picked as [string, string, string];
}

/** Builds one applicant deterministically from the scenario's random stream. */
export function makeApplicant(rand: () => number, index: number, opts: SeedOptions = {}) {
  const needsGroundFloor = rand() < GROUND_FLOOR_RATE;
  const needsScribe = needsGroundFloor && rand() < SCRIBE_RATE_OF_GROUND_FLOOR;
  const waiverEligible = opts.waiverEligible ?? rand() < WAIVER_RATE;
  const randomDob = new Date(DOB_FROM_MS + Math.floor(rand() * DOB_SPAN_DAYS) * DAY_MS).toISOString().slice(0, 10);
  return {
    name: `Applicant ${index + 1}`,
    dob: opts.dob?.(index) ?? randomDob,
    districtPrefs: pickDistricts(rand),
    needsGroundFloor,
    needsScribe,
    waiverEligible,
    // strictly increasing: one second apart, so tie-breaks by application time are total
    appliedAt: new Date(APPLIED_FROM_MS + index * 1000).toISOString(),
  };
}

export async function seedApplicants(ctx: Ctx, n: number, opts: SeedOptions = {}): Promise<string[]> {
  const ids: string[] = [];
  for (let start = 0; start < n; start += BULK_CHUNK) {
    const chunk = Array.from({ length: Math.min(BULK_CHUNK, n - start) }, (_, i) => makeApplicant(ctx.rand, start + i, opts));
    const res = await ctx.api.registration.request<{ applicantIds: string[] }>('POST', '/admin/applicants/bulk', { applicants: chunk }, { timeoutMs: 120_000 });
    ids.push(...expectStatus(res, [201], 'bulk register').body.applicantIds);
  }
  return ids;
}
