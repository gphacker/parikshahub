import type { Ctx } from '../ctx.js';

export interface InvariantOutcome {
  ok: boolean;
  details: string[];
}

export interface Invariant {
  id: number | string;
  title: string;
  check(ctx: Ctx): Promise<InvariantOutcome>;
}
