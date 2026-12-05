import { describe, expect, it } from 'vitest';
import { capacityFactor } from '../src/scenarios/s02-allocation.js';

const BASE_CAPACITY = 941_000;

describe('capacityFactor', () => {
  it('keeps the scenario floor so small runs keep roomy centres', () => {
    expect(capacityFactor(20_000, BASE_CAPACITY)).toBe(0.05);
  });

  it('sizes centres to 1.25x the applicants when the floor is lifted, so the demo fills every shift', () => {
    const factor = capacityFactor(5_000, BASE_CAPACITY, 0);
    expect(factor * BASE_CAPACITY).toBeCloseTo(6_250, 6);
  });

  it('never exceeds the ceiling', () => {
    expect(capacityFactor(100_000_000, BASE_CAPACITY)).toBe(10);
  });
});
