import { inv01Fees } from './inv01-fees.js';
import { inv02Capacity } from './inv02-capacity.js';
import { inv03OneSeat } from './inv03-one-seat.js';
import { inv04Sheets } from './inv04-sheets.js';
import { inv05Traceability } from './inv05-traceability.js';
import { inv4aCards } from './inv-4a-cards.js';
import type { Invariant } from './types.js';

export type { Invariant, InvariantOutcome } from './types.js';

export const INVARIANTS: ReadonlyMap<number | string, Invariant> = new Map<number | string, Invariant>([inv01Fees, inv02Capacity, inv03OneSeat, inv04Sheets, inv05Traceability, inv4aCards].map((i) => [i.id, i]));
