import { createHash } from 'node:crypto';
import { canonicalJson, hashCanonicalArray, seatsOutputHash } from '@ph/shared';
import type { ApplicantIn, CentreShiftIn, SeatOut } from './types.js';

export { canonicalJson };

const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function inputHash(applicants: readonly ApplicantIn[], centreShifts: readonly CentreShiftIn[]): string {
  const hash = createHash('sha256');
  hash.update('{"applicants":');
  hashCanonicalArray(hash, [...applicants].sort((a, b) => byString(a.applicantId, b.applicantId)));
  hash.update(',"centreShifts":');
  hashCanonicalArray(hash, [...centreShifts].sort((a, b) => byString(a.centreId, b.centreId) || a.shift - b.shift));
  hash.update('}');
  return hash.digest('hex');
}

/**
 * Hash of the published seat shape (viaFallbackDistrict is a reporting flag, not part of the seat —
 * ledger ruling), prefixed by the algorithm version. Seats must already be in canonical order.
 */
export function outputHash(algorithmVersion: string, seats: readonly SeatOut[]): string {
  return seatsOutputHash(seats, algorithmVersion);
}
