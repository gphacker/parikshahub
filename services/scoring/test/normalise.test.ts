import { describe, expect, it } from 'vitest';
import { normalise, roundHalfAway } from '../src/math/normalise.js';

const row = (sheetId: string, shift: 1 | 2 | 3, raw: number) => ({ sheetId, shift, rawQuarters: raw * 4 });
const ROWS = [
  row('S1-a', 1, 10), row('S1-b', 1, 20), row('S1-c', 1, 30),
  row('S2-a', 2, 40), row('S2-b', 2, 50), row('S2-c', 2, 60),
  row('S3-a', 3, 25), row('S3-b', 3, 35), row('S3-c', 3, 45),
];

describe('normalise', () => {
  it('uses population SDs per shift and overall', () => {
    const r = normalise(ROWS);
    if (!r.ok) throw new Error(r.reason);
    for (const s of [1, 2, 3] as const) expect(r.stats.shift[s].sd).toBeCloseTo(8.16497, 5);
    expect(r.stats.overall.mean).toBeCloseTo(35, 10);
    // overall deviations: -25,-15,-5,5,15,25,-10,0,10 → squares sum 1950 → /9 → sd = sqrt(216.67) = 14.719601
    expect(r.stats.overall.sd).toBeCloseTo(Math.sqrt(1950 / 9), 10);
  });

  it('maps a raw 10 in shift 1 onto the overall scale', () => {
    const r = normalise(ROWS);
    if (!r.ok) throw new Error(r.reason);
    // (10 − 20) / 8.164966 = −1.2247449; × 14.719601 = −18.0277564; + 35 = 16.9722436 → "16.97"
    expect(r.marks.find((m) => m.sheetId === 'S1-a')!.normalised).toBe('16.97');
  });

  it('is independent of input order', () => {
    const a = normalise(ROWS);
    const b = normalise([...ROWS].reverse());
    expect(b).toEqual(a);
  });

  it('refuses a shift where everyone scored the same (zero SD)', () => {
    expect(normalise([row('x', 1, 10), row('y', 1, 10), ...ROWS.slice(3)])).toEqual({ ok: false, reason: 'zero_sd:shift_1' });
  });

  it('refuses when a shift has no sheets', () => {
    expect(normalise(ROWS.slice(0, 6))).toEqual({ ok: false, reason: 'empty_shift:shift_3' });
  });
});

describe('roundHalfAway', () => {
  it('rounds halves away from zero despite binary floating point', () => {
    expect(roundHalfAway(2.345, 2)).toBe('2.35');
    expect(roundHalfAway(-2.345, 2)).toBe('-2.35');
    expect(roundHalfAway(1.005, 2)).toBe('1.01');
    expect(roundHalfAway(0, 2)).toBe('0.00');
    expect(roundHalfAway(-0.001, 2)).toBe('0.00');
  });
});
