import { inv01Fees } from './inv01-fees.js';
import type { Invariant } from './types.js';

export type { Invariant, InvariantOutcome } from './types.js';

export const INVARIANTS: ReadonlyMap<number | string, Invariant> = new Map([inv01Fees].map((i) => [i.id, i]));
