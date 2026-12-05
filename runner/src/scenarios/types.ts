import type { Ctx } from '../ctx.js';

export interface Scenario {
  id: number;
  title: string;
  defaultScale: number;
  invariants: Array<number | string>;
  run(ctx: Ctx): Promise<void>;
}

export interface InvariantResult {
  scenario: number;
  invariant: number | string;
  title: string;
  ok: boolean;
  details: string[];
}
