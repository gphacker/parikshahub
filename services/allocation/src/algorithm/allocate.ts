import { outputHash } from './hash.js';
import { ALGORITHM_VERSION, type AllocationResult, type ApplicantIn, type CentreShiftIn, type SeatOut } from './types.js';

type Tier = 'scribe' | 'groundFloor' | 'upper';

/** Free-seat bookkeeping for one centre-shift: the next seat number and last seat number of each tier. */
interface Slot {
  cs: CentreShiftIn;
  next: Record<Tier, number>;
  last: Record<Tier, number>;
}

/** A district's centre-shifts in (shift, centreCode) order, with one forward-only cursor per tier. */
interface District {
  slots: Slot[];
  cursor: Record<Tier, number>;
}

const ACCESSIBLE_SCRIBE: readonly Tier[] = ['scribe'];
const ACCESSIBLE_GROUND: readonly Tier[] = ['groundFloor', 'scribe'];
const GENERAL: readonly Tier[] = ['upper', 'groundFloor', 'scribe'];

const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function validCentreShift(c: CentreShiftIn): boolean {
  const ints = [c.capacity, c.groundFloorCapacity, c.scribeCapacity].every((n) => Number.isInteger(n) && n >= 0);
  return ints && c.scribeCapacity <= c.groundFloorCapacity && c.groundFloorCapacity <= c.capacity && [1, 2, 3].includes(c.shift);
}

function buildDistricts(centreShifts: readonly CentreShiftIn[]): Map<string, District> {
  const sorted = [...centreShifts].sort((a, b) => a.shift - b.shift || byString(a.centreCode, b.centreCode) || byString(a.centreId, b.centreId));
  const districts = new Map<string, District>();
  for (const cs of sorted) {
    const slot: Slot = {
      cs,
      next: { scribe: 1, groundFloor: cs.scribeCapacity + 1, upper: cs.groundFloorCapacity + 1 },
      last: { scribe: cs.scribeCapacity, groundFloor: cs.groundFloorCapacity, upper: cs.capacity },
    };
    const district = districts.get(cs.districtId) ?? { slots: [], cursor: { scribe: 0, groundFloor: 0, upper: 0 } };
    district.slots.push(slot);
    districts.set(cs.districtId, district);
  }
  return districts;
}

/** Takes the lowest free seat of a tier in a district. Cursors only move forward: seats are never returned. */
function take(district: District, tier: Tier): { slot: Slot; seatNo: number } | undefined {
  let i = district.cursor[tier];
  while (i < district.slots.length && district.slots[i]!.next[tier] > district.slots[i]!.last[tier]) i++;
  district.cursor[tier] = i;
  const slot = district.slots[i];
  if (!slot) return undefined;
  const seatNo = slot.next[tier];
  slot.next[tier] = seatNo + 1;
  return { slot, seatNo };
}

function districtOrder(a: ApplicantIn, nearest: Readonly<Record<string, readonly string[]>>): string[] {
  return [...new Set([...a.prefs, ...(nearest[a.prefs[0]] ?? [])])];
}

function seatApplicant(
  a: ApplicantIn,
  tiers: readonly Tier[],
  districts: Map<string, District>,
  nearest: Readonly<Record<string, readonly string[]>>,
): SeatOut | undefined {
  for (const districtId of districtOrder(a, nearest)) {
    const district = districts.get(districtId);
    if (!district) continue;
    for (const tier of tiers) {
      const got = take(district, tier);
      if (!got) continue;
      const { cs } = got.slot;
      return {
        applicantId: a.applicantId,
        centreId: cs.centreId,
        centreCode: cs.centreCode,
        districtId: cs.districtId,
        shift: cs.shift,
        seatNo: got.seatNo,
        viaFallbackDistrict: !a.prefs.includes(districtId),
      };
    }
  }
  return undefined;
}

function inputProblems(applicants: readonly ApplicantIn[], centreShifts: readonly CentreShiftIn[]): string[] {
  const reasons: string[] = [];
  const seenCs = new Set<string>();
  for (const c of centreShifts) {
    const key = `${c.centreId}:${c.shift}`;
    if (!validCentreShift(c)) reasons.push(`invalid_centre_shift:${key}`);
    if (seenCs.has(key)) reasons.push(`duplicate_centre_shift:${key}`);
    seenCs.add(key);
  }
  const seenApplicants = new Set<string>();
  for (const a of applicants) {
    if (seenApplicants.has(a.applicantId)) reasons.push(`duplicate_applicant:${a.applicantId}`);
    seenApplicants.add(a.applicantId);
  }
  return reasons;
}

/**
 * Accessibility-first, first-come seat allocation. Pure and deterministic: the same input in any order
 * gives the same seats and outputHash. All-or-nothing: any unseatable applicant fails the whole run.
 */
export function allocate(
  applicants: readonly ApplicantIn[],
  centreShifts: readonly CentreShiftIn[],
  nearest: Readonly<Record<string, readonly string[]>>,
  algorithmVersion: string = ALGORITHM_VERSION,
): AllocationResult {
  const problems = inputProblems(applicants, centreShifts);
  if (problems.length) return { ok: false, reasons: problems };

  const keyed = applicants.map((a) => ({ a, t: Date.parse(a.appliedAt) }));
  keyed.sort((x, y) => x.t - y.t || byString(x.a.applicantId, y.a.applicantId));
  const ordered = keyed.map((k) => k.a);
  const accessible = ordered.filter((a) => a.needsGroundFloor || a.needsScribe);
  const general = ordered.filter((a) => !a.needsGroundFloor && !a.needsScribe);

  const districts = buildDistricts(centreShifts);
  const seats: SeatOut[] = [];
  const reasons: string[] = [];
  for (const a of accessible) {
    const seat = seatApplicant(a, a.needsScribe ? ACCESSIBLE_SCRIBE : ACCESSIBLE_GROUND, districts, nearest);
    if (seat) seats.push(seat);
    else reasons.push(`accessibility_unmet:${a.applicantId}`);
  }
  for (const a of general) {
    const seat = seatApplicant(a, GENERAL, districts, nearest);
    if (seat) seats.push(seat);
    else reasons.push(`no_capacity:${a.applicantId}`);
  }
  if (reasons.length) return { ok: false, reasons };

  seats.sort((x, y) => byString(x.centreId, y.centreId) || x.shift - y.shift || x.seatNo - y.seatNo);
  return { ok: true, seats, outputHash: outputHash(algorithmVersion, seats) };
}
