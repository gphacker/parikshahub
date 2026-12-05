import { createHash, type Hash } from 'node:crypto';

/** Version tag mixed into every allocation output hash; bump it whenever the algorithm's results can change. */
export const ALLOCATION_ALGORITHM_VERSION = 'alloc-v1';

/** JSON with object keys sorted at every level, so equal values always serialise identically. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** Streams a canonical JSON array into a hash without building one giant string (900k seats). */
export function hashCanonicalArray(hash: Hash, items: Iterable<unknown>): void {
  hash.update('[');
  let first = true;
  for (const item of items) {
    hash.update(first ? canonicalJson(item) : `,${canonicalJson(item)}`);
    first = false;
  }
  hash.update(']');
}

export interface PublishedSeat {
  applicantId: string;
  centreId: string;
  centreCode: string;
  districtId: string;
  shift: number;
  seatNo: number;
}

/**
 * The allocation output hash: algorithm version + canonical JSON of the published seat shape, in
 * (centreId, shift, seatNo) order. Allocation and admit-cards both compute it, so it lives here.
 */
export function seatsOutputHash(seats: Iterable<PublishedSeat>, algorithmVersion = ALLOCATION_ALGORITHM_VERSION): string {
  const hash = createHash('sha256');
  hash.update(algorithmVersion);
  const shaped = (function* () {
    for (const s of seats) {
      yield { applicantId: s.applicantId, centreId: s.centreId, centreCode: s.centreCode, districtId: s.districtId, shift: s.shift, seatNo: s.seatNo };
    }
  })();
  hashCanonicalArray(hash, shaped);
  return hash.digest('hex');
}
