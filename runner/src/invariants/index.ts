import { inv01Fees } from './inv01-fees.js';
import { inv02Capacity } from './inv02-capacity.js';
import { inv03OneSeat } from './inv03-one-seat.js';
import type { Invariant } from './types.js';

export type { Invariant, InvariantOutcome } from './types.js';

export const INVARIANTS: ReadonlyMap<number | string, Invariant> = new Map([inv01Fees, inv02Capacity, inv03OneSeat].map((i) => [i.id, i]));
