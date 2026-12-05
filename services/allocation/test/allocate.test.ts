import { describe, expect, it } from 'vitest';
import { allocate } from '../src/algorithm/allocate.js';
import { inputHash } from '../src/algorithm/hash.js';
import type { ApplicantIn, CentreShiftIn } from '../src/algorithm/types.js';

const at = (minute: number) => new Date(Date.UTC(2026, 8, 1, 0, minute)).toISOString();

function applicant(id: string, minute: number, prefs: [string, string, string], extra: Partial<ApplicantIn> = {}): ApplicantIn {
  return { applicantId: id, appliedAt: at(minute), prefs, needsGroundFloor: false, needsScribe: false, ...extra };
}

function cs(centreId: string, districtId: string, capacity: number, groundFloorCapacity = 0, scribeCapacity = 0, shift: 1 | 2 | 3 = 1): CentreShiftIn {
  return { centreId, centreCode: centreId, districtId, shift, capacity, groundFloorCapacity, scribeCapacity };
}

const P: [string, string, string] = ['D01', 'D02', 'D03'];

describe('allocate', () => {
  it('refuses a partial result when capacity runs out', () => {
    const result = allocate([applicant('A1', 1, P), applicant('A2', 2, P), applicant('A3', 3, P)], [cs('C1', 'D01', 2)], {});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reasons.some((r) => r.startsWith('no_capacity:'))).toBe(true);
    expect(result).not.toHaveProperty('seats');
  });

  it('reports an impossible scribe need', () => {
    const result = allocate([applicant('A1', 1, P, { needsGroundFloor: true, needsScribe: true })], [cs('C1', 'D01', 10, 5, 0)], {});
    expect(result).toEqual({ ok: false, reasons: ['accessibility_unmet:A1'] });
  });

  it('gives a scribe applicant a seat in the scribe tier', () => {
    const result = allocate(
      [applicant('A1', 1, P), applicant('A2', 2, P, { needsGroundFloor: true, needsScribe: true })],
      [cs('C1', 'D01', 10, 4, 2)],
      {},
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.seats.find((s) => s.applicantId === 'A2')!.seatNo).toBeLessThanOrEqual(2);
  });

  it('serves a later ground-floor applicant before an earlier normal applicant', () => {
    // One centre: one ground-floor seat, one upper seat. The normal applicant applied first.
    const result = allocate([applicant('A1', 1, P), applicant('A2', 2, P, { needsGroundFloor: true })], [cs('C1', 'D01', 2, 1, 0)], {});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.seats.find((s) => s.applicantId === 'A2')!.seatNo).toBe(1);
    expect(result.seats.find((s) => s.applicantId === 'A1')!.seatNo).toBe(2);
  });

  it('gives the last seat in a district to the earlier application', () => {
    const result = allocate([applicant('A2', 2, P), applicant('A1', 1, P)], [cs('C1', 'D01', 1), cs('C2', 'D02', 1)], {});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.seats.find((s) => s.applicantId === 'A1')!.districtId).toBe('D01');
    expect(result.seats.find((s) => s.applicantId === 'A2')!.districtId).toBe('D02');
  });

  it('marks a seat in a nearest-district fallback', () => {
    const result = allocate([applicant('A1', 1, P)], [cs('C9', 'D09', 1)], { D01: ['D09'] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.seats).toEqual([
      { applicantId: 'A1', centreId: 'C9', centreCode: 'C9', districtId: 'D09', shift: 1, seatNo: 1, viaFallbackDistrict: true },
    ]);
  });

  it('fills shift 1 before shift 2 within a district', () => {
    const result = allocate([applicant('A1', 1, P)], [cs('C1', 'D01', 1, 0, 0, 2), cs('C2', 'D01', 1, 0, 0, 1)], {});
    expect(result.ok && result.seats[0]!.centreId).toBe('C2');
  });

  it('hashes input independently of order', () => {
    const a = [applicant('A1', 1, P), applicant('A2', 2, P)];
    const c = [cs('C1', 'D01', 2), cs('C2', 'D02', 2)];
    expect(inputHash(a, c)).toBe(inputHash([...a].reverse(), [...c].reverse()));
    expect(inputHash(a, c)).not.toBe(inputHash(a.slice(0, 1), c));
  });

  it.skipIf(!process.env.PERF)('allocates 900 000 applicants over 450 centres x 3 shifts in under 20 s', () => {
    const districts = Array.from({ length: 30 }, (_, i) => `D${String(i + 1).padStart(2, '0')}`);
    const shifts: CentreShiftIn[] = [];
    for (let c = 0; c < 450; c++) {
      for (const shift of [1, 2, 3] as const) {
        shifts.push({ centreId: `C${c}`, centreCode: `C${String(c).padStart(3, '0')}`, districtId: districts[c % 30]!, shift, capacity: 700, groundFloorCapacity: 60, scribeCapacity: 5 });
      }
    }
    const applicants: ApplicantIn[] = Array.from({ length: 900_000 }, (_, i) => ({
      applicantId: `A${String(i).padStart(7, '0')}`,
      appliedAt: new Date(Date.UTC(2026, 8, 1) + i * 1000).toISOString(),
      prefs: [districts[i % 30]!, districts[(i + 1) % 30]!, districts[(i + 2) % 30]!],
      needsGroundFloor: i % 33 === 0,
      needsScribe: i % 3300 === 0,
    }));
    const started = performance.now();
    const result = allocate(applicants, shifts, {});
    const ms = performance.now() - started;
    process.stdout.write(`perf: allocated 900000 applicants in ${Math.round(ms)} ms\n`);
    expect(result.ok).toBe(true);
    expect(ms).toBeLessThan(20_000);
  });
});
