import { QUARTERS_PER_MARK, SHIFTS, type Shift } from './types.js';

export interface NormaliseRow {
  sheetId: string;
  shift: Shift;
  rawQuarters: number;
}

export interface Stats {
  mean: number;
  sd: number;
  n: number;
}

export type NormaliseResult =
  | { ok: true; stats: { shift: Record<Shift, Stats>; overall: Stats }; marks: Array<{ sheetId: string; normalised: string }> }
  | { ok: false; reason: string };

const DECIMALS = 2;
const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Rounds half away from zero to `dp` places and formats it. Binary floats such as 2.345 (really 2.34499…)
 * are first snapped to 15 significant digits, so the decimal the user sees is the one that gets rounded.
 */
export function roundHalfAway(x: number, dp: number): string {
  const scale = 10 ** dp;
  const scaled = Number((Math.abs(x) * scale).toPrecision(15));
  const rounded = Math.round(scaled) / scale;
  const signed = x < 0 && rounded !== 0 ? -rounded : rounded;
  return signed.toFixed(dp);
}

/** Population mean and SD, summing in the given (sheetId) order so results are reproducible bit for bit. */
function stats(values: number[]): Stats {
  const n = values.length;
  const mean = values.reduce((s, v) => s + v, 0) / n;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / n;
  return { mean, sd: Math.sqrt(variance), n };
}

/**
 * Equi-percentile-free z-score normalisation across shifts: each shift's raw marks are standardised with that
 * shift's mean and SD, then mapped onto the mean and SD of all candidates together.
 */
export function normalise(rows: readonly NormaliseRow[]): NormaliseResult {
  const ordered = [...rows].sort((a, b) => byString(a.sheetId, b.sheetId));
  const raw = (r: NormaliseRow) => r.rawQuarters / QUARTERS_PER_MARK;
  const perShift = {} as Record<Shift, Stats>;
  for (const shift of SHIFTS) {
    const values = ordered.filter((r) => r.shift === shift).map(raw);
    if (values.length === 0) return { ok: false, reason: `empty_shift:shift_${shift}` };
    const s = stats(values);
    if (s.sd === 0) return { ok: false, reason: `zero_sd:shift_${shift}` };
    perShift[shift] = s;
  }
  const overall = stats(ordered.map(raw));
  const marks = ordered.map((r) => {
    const s = perShift[r.shift];
    return { sheetId: r.sheetId, normalised: roundHalfAway(((raw(r) - s.mean) / s.sd) * overall.sd + overall.mean, DECIMALS) };
  });
  return { ok: true, stats: { shift: perShift, overall }, marks };
}
