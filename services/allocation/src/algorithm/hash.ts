import { createHash, type Hash } from 'node:crypto';
import type { ApplicantIn, CentreShiftIn, SeatOut } from './types.js';

/** JSON with object keys sorted at every level, so equal values always serialise identically. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Streams a canonical JSON array into the hash without building one giant string (900k seats). */
function updateArray(hash: Hash, items: readonly unknown[]): void {
  hash.update('[');
  items.forEach((item, i) => hash.update(i === 0 ? canonicalJson(item) : `,${canonicalJson(item)}`));
  hash.update(']');
}

export function inputHash(applicants: readonly ApplicantIn[], centreShifts: readonly CentreShiftIn[]): string {
  const hash = createHash('sha256');
  hash.update('{"applicants":');
  updateArray(hash, [...applicants].sort((a, b) => byString(a.applicantId, b.applicantId)));
  hash.update(',"centreShifts":');
  updateArray(hash, [...centreShifts].sort((a, b) => byString(a.centreId, b.centreId) || a.shift - b.shift));
  hash.update('}');
  return hash.digest('hex');
}

/**
 * Hash of the published seat shape (viaFallbackDistrict is a reporting flag, not part of the seat —
 * ledger ruling), prefixed by the algorithm version. Seats must already be in canonical order.
 */
export function outputHash(algorithmVersion: string, seats: readonly SeatOut[]): string {
  const hash = createHash('sha256');
  hash.update(algorithmVersion);
  updateArray(
    hash,
    seats.map(({ viaFallbackDistrict: _flag, ...seat }) => seat),
  );
  return hash.digest('hex');
}
