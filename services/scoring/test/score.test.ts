import { describe, expect, it } from 'vitest';
import { scoreSheet } from '../src/math/score.js';
import type { ShiftKey } from '../src/math/types.js';

const key = (overrides: Record<number, Partial<{ correct: string[]; dropped: boolean }>> = {}): ShiftKey =>
  Array.from({ length: 150 }, (_, i) => ({ qNo: i + 1, correct: ['A'], dropped: false, ...overrides[i + 1] }));

describe('scoreSheet', () => {
  it('gives 600 quarters for all correct', () => {
    expect(scoreSheet('A'.repeat(150), key())).toMatchObject({ rawQuarters: 600, correct: 150, wrong: 0, blank: 0 });
  });

  it('takes a quarter mark for a wrong answer (+4 lost, -1 given)', () => {
    // 149 × 4 − 1 = 595 (the plan's 596 is the one-blank total)
    expect(scoreSheet('B' + 'A'.repeat(149), key()).rawQuarters).toBe(595);
  });

  it('scores a blank as zero', () => {
    const r = scoreSheet('-' + 'A'.repeat(149), key());
    expect(r.rawQuarters).toBe(596);
    expect(r.perQuestion[0]).toMatchObject({ qNo: 1, outcome: 'blank', quarters: 0 });
  });

  it('accepts any of several correct options', () => {
    expect(scoreSheet('C' + 'A'.repeat(149), key({ 1: { correct: ['B', 'C'] } })).perQuestion[0]).toMatchObject({ outcome: 'correct', quarters: 4 });
  });

  it('gives +4 on a dropped question whatever the answer, counted as neither correct nor wrong', () => {
    const k = key({ 1: { dropped: true }, 2: { dropped: true } });
    const r = scoreSheet('-B' + 'A'.repeat(148), k);
    expect(r.rawQuarters).toBe(600);
    expect(r).toMatchObject({ correct: 148, wrong: 0, blank: 0 });
    expect(r.perQuestion.slice(0, 2).map((q) => q.outcome)).toEqual(['dropped', 'dropped']);
  });
});
