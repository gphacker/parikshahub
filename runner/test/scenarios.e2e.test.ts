import { describe, expect, it } from 'vitest';
import { runScenario } from '../src/scenarios/index.js';

describe('scenarios against the live stack', () => {
  it('scenario 1 passes', async () => {
    const results = await runScenario(1, { seed: 7, scale: 1 });
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) expect(r, `${r.invariant}: ${r.details.join('; ')}`).toMatchObject({ ok: true });
  });
});
