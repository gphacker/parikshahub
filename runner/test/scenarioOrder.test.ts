import { describe, expect, it } from 'vitest';
import { allScenarioIds, SCENARIOS } from '../src/scenarios/index.js';

describe('scenario all', () => {
  it('runs every scenario, smallest default scale first, so none inherits the 9 lakh data set', () => {
    const ids = allScenarioIds();
    expect([...ids].sort((a, b) => a - b)).toEqual([...SCENARIOS.keys()].sort((a, b) => a - b));
    const scales = ids.map((id) => SCENARIOS.get(id)!.defaultScale);
    expect(scales).toEqual([...scales].sort((a, b) => a - b));
    expect(ids.at(-1)).toBe(2);
  });
});
