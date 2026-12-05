import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { allocate } from '../src/algorithm/allocate.js';
import type { ApplicantIn, CentreShiftIn } from '../src/algorithm/types.js';

const DISTRICTS = ['D01', 'D02', 'D03', 'D04', 'D05'];

const centreShiftArb = fc
  .record({
    district: fc.constantFrom(...DISTRICTS),
    shift: fc.constantFrom(1 as const, 2 as const, 3 as const),
    capacity: fc.integer({ min: 0, max: 40 }),
    gfShare: fc.double({ min: 0, max: 1, noNaN: true }),
    scribeShare: fc.double({ min: 0, max: 1, noNaN: true }),
  })
  .map(({ district, shift, capacity, gfShare, scribeShare }) => {
    const groundFloorCapacity = Math.floor(capacity * gfShare);
    return { district, shift, capacity, groundFloorCapacity, scribeCapacity: Math.floor(groundFloorCapacity * scribeShare) };
  });

const prefsArb = fc.shuffledSubarray(DISTRICTS, { minLength: 3, maxLength: 3 }) as fc.Arbitrary<[string, string, string]>;

const applicantArb = fc.record({
  prefs: prefsArb,
  minute: fc.integer({ min: 0, max: 10_000 }),
  needsGroundFloor: fc.integer({ min: 0, max: 9 }).map((n) => n === 0),
  scribe: fc.integer({ min: 0, max: 30 }),
});

const worldArb = fc.record({
  centreShifts: fc.array(centreShiftArb, { minLength: 1, maxLength: 20 }),
  applicants: fc.array(applicantArb, { maxLength: 300 }),
  seed: fc.integer(),
});

function build(world: fc.RecordValue<typeof worldArb>) {
  const centreShifts: CentreShiftIn[] = world.centreShifts.map((c, i) => ({
    centreId: `C${String(i).padStart(2, '0')}`,
    centreCode: `K${String((i * 7) % 20).padStart(2, '0')}-${i}`,
    districtId: c.district,
    shift: c.shift,
    capacity: c.capacity,
    groundFloorCapacity: c.groundFloorCapacity,
    scribeCapacity: c.scribeCapacity,
  }));
  const applicants: ApplicantIn[] = world.applicants.map((a, i) => ({
    applicantId: `A${String(i).padStart(7, '0')}`,
    appliedAt: new Date(Date.UTC(2026, 8, 1) + a.minute * 60_000).toISOString(),
    prefs: a.prefs,
    needsGroundFloor: a.needsGroundFloor || a.scribe === 0,
    needsScribe: a.scribe === 0,
  }));
  return { applicants, centreShifts };
}

function shuffle<T>(items: T[], seed: number): T[] {
  const out = [...items];
  let s = seed >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const MIN_OK_RUNS = 50;
const NEAREST = { D01: ['D02', 'D03', 'D04', 'D05'], D02: ['D01', 'D05'], D03: ['D04'], D04: ['D03', 'D05'], D05: ['D01'] };

describe('allocate properties', () => {
  it('respects capacity, tiers and uniqueness, and is input-order independent', () => {
    let okRuns = 0;
    fc.assert(
      fc.property(worldArb, (world) => {
        const { applicants, centreShifts } = build(world);
        const result = allocate(applicants, centreShifts, NEAREST);
        if (!result.ok) {
          expect(result.reasons.length).toBeGreaterThan(0);
          return;
        }
        okRuns++;
        const byKey = new Map(centreShifts.map((c) => [`${c.centreId}/${c.shift}`, c]));
        const used = new Map<string, Set<number>>();
        for (const seat of result.seats) {
          const key = `${seat.centreId}/${seat.shift}`;
          const c = byKey.get(key)!;
          const seen = used.get(key) ?? new Set<number>();
          expect(seen.has(seat.seatNo)).toBe(false);
          seen.add(seat.seatNo);
          used.set(key, seen);
          expect(seat.seatNo).toBeGreaterThanOrEqual(1);
          expect(seat.seatNo).toBeLessThanOrEqual(c.capacity);
        }
        for (const [key, seats] of used) expect(seats.size).toBeLessThanOrEqual(byKey.get(key)!.capacity);

        expect(result.seats.map((s) => s.applicantId).sort()).toEqual(applicants.map((a) => a.applicantId).sort());
        const seatOf = new Map(result.seats.map((s) => [s.applicantId, s]));
        for (const a of applicants) {
          const seat = seatOf.get(a.applicantId)!;
          const c = byKey.get(`${seat.centreId}/${seat.shift}`)!;
          if (a.needsGroundFloor) expect(seat.seatNo).toBeLessThanOrEqual(c.groundFloorCapacity);
          if (a.needsScribe) expect(seat.seatNo).toBeLessThanOrEqual(c.scribeCapacity);
        }

        const again = allocate(shuffle(applicants, world.seed), shuffle(centreShifts, world.seed + 1), NEAREST);
        expect(again.ok && again.outputHash).toBe(result.outputHash);
      }),
      { numRuns: 200 },
    );
    // Guard against a generator that only ever produces infeasible worlds (properties never checked).
    expect(okRuns).toBeGreaterThanOrEqual(MIN_OK_RUNS);
  });
});
