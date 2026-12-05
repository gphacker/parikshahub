import { describe, expect, it } from 'vitest';
import { keyDiff } from '../src/math/keyDiff.js';
import type { ShiftKey } from '../src/math/types.js';

const base = (): ShiftKey => Array.from({ length: 150 }, (_, i) => ({ qNo: i + 1, correct: ['B'], dropped: false }));

describe('keyDiff', () => {
  it('explains each changed question and only those', () => {
    const before = base();
    const after = base().map((k) => (k.qNo === 17 ? { ...k, correct: ['C'] } : k.qNo === 42 ? { ...k, dropped: true } : k));
    const responses = Array.from({ length: 150 }, (_, i) => (i + 1 === 17 ? 'C' : i + 1 === 42 ? 'A' : 'B')).join('');
    const diff = keyDiff(responses, before, after);
    expect(diff).toEqual([
      { qNo: 17, answer: 'C', before: { correct: ['B'], dropped: false, quarters: -1 }, after: { correct: ['C'], dropped: false, quarters: 4 }, deltaQuarters: 5, reason: 'key_changed' },
      { qNo: 42, answer: 'A', before: { correct: ['B'], dropped: false, quarters: -1 }, after: { correct: ['B'], dropped: true, quarters: 4 }, deltaQuarters: 5, reason: 'dropped' },
    ]);
  });

  it('reports an un-dropped question', () => {
    const before = base().map((k) => (k.qNo === 5 ? { ...k, dropped: true } : k));
    const diff = keyDiff('-'.repeat(150), before, base());
    expect(diff).toEqual([
      { qNo: 5, answer: '-', before: { correct: ['B'], dropped: true, quarters: 4 }, after: { correct: ['B'], dropped: false, quarters: 0 }, deltaQuarters: -4, reason: 'undropped' },
    ]);
  });
});
