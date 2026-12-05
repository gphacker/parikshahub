import { describe, expect, it } from 'vitest';
import { runScenario } from '../src/scenarios/index.js';

// Scenario waits scale with what the stack already holds (the demo seed and earlier runs),
// so a used stack needs far longer than the runner's 5-minute default.
const SCENARIO_TIMEOUT_MS = 30 * 60_000;

describe('scenarios against the live stack', () => {
  it('scenario 1 passes', async () => {
    const results = await runScenario(1, { seed: 7, scale: 1 });
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) expect(r, `${r.invariant}: ${r.details.join('; ')}`).toMatchObject({ ok: true });
  }, SCENARIO_TIMEOUT_MS);

  it('scenario 4 passes at 2 000 applicants', async () => {
    const results = await runScenario(4, { seed: 7, scale: 2000 });
    expect(results.map((r) => r.invariant)).toEqual([2, 3, '4a']);
    for (const r of results) expect(r, `${r.invariant}: ${r.details.join('; ')}`).toMatchObject({ ok: true });
  }, SCENARIO_TIMEOUT_MS);

  it('scenario 2 passes at 20 000 applicants', async () => {
    const results = await runScenario(2, { seed: 7, scale: 20_000 });
    expect(results.map((r) => r.invariant)).toEqual([2, 3]);
    for (const r of results) expect(r, `${r.invariant}: ${r.details.join('; ')}`).toMatchObject({ ok: true });
  }, SCENARIO_TIMEOUT_MS);

  it('scenario 7 passes at 300 sheets', async () => {
    const results = await runScenario(7, { seed: 7, scale: 300 });
    expect(results.map((r) => r.invariant)).toEqual([4]);
    for (const r of results) expect(r, `${r.invariant}: ${r.details.join('; ')}`).toMatchObject({ ok: true });
  }, SCENARIO_TIMEOUT_MS);

  it('scenario 10 passes at 600 sheets', async () => {
    const results = await runScenario(10, { seed: 10, scale: 600 });
    expect(results.map((r) => r.invariant)).toEqual([4, 5]);
    for (const r of results) expect(r, `${r.invariant}: ${r.details.join('; ')}`).toMatchObject({ ok: true });
  }, SCENARIO_TIMEOUT_MS);
});
