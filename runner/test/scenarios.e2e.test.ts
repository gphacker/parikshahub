import { describe, expect, it } from 'vitest';
import { runScenario } from '../src/scenarios/index.js';

describe('scenarios against the live stack', () => {
  it('scenario 1 passes', async () => {
    const results = await runScenario(1, { seed: 7, scale: 1 });
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) expect(r, `${r.invariant}: ${r.details.join('; ')}`).toMatchObject({ ok: true });
  });

  it('scenario 2 passes at 20 000 applicants', async () => {
    const results = await runScenario(2, { seed: 7, scale: 20_000 });
    expect(results.map((r) => r.invariant)).toEqual([2, 3]);
    for (const r of results) expect(r, `${r.invariant}: ${r.details.join('; ')}`).toMatchObject({ ok: true });
  });
});
