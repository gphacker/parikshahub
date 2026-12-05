import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decodeSheet, demoAnswerKey } from '@ph/sheet-codec';
import { generateBatch, generateBatchAsync } from '../src/generate.js';

const sheets = Array.from({ length: 20 }, (_, i) => ({ candidateId: `A${String(i + 1).padStart(7, '0')}`, shift: ((i % 3) + 1) as 1 | 2 | 3 }));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

describe('generateBatch', () => {
  it('is deterministic per seed', () => {
    const a = generateBatch({ hubId: 'HUB01', batchId: 'B1', seed: 5, sheets, correctRate: 0.7 });
    const b = generateBatch({ hubId: 'HUB01', batchId: 'B1', seed: 5, sheets, correctRate: 0.7 });
    expect(a.map((s) => sha(s.png))).toEqual(b.map((s) => sha(s.png)));
    const c = generateBatch({ hubId: 'HUB01', batchId: 'B1', seed: 6, sheets, correctRate: 0.7 });
    expect(c.map((s) => sha(s.png))).not.toEqual(a.map((s) => sha(s.png)));
  });

  it('names sheets S<shift>-<candidateId> and answers near the requested correct rate', () => {
    const batch = generateBatch({ hubId: 'HUB01', batchId: 'B1', seed: 5, sheets, correctRate: 0.8 });
    expect(batch[1]!.sheetId).toBe('S2-A0000002');
    let correct = 0;
    let total = 0;
    for (const s of batch) {
      const read = decodeSheet(s.png);
      if (read.kind !== 'read') throw new Error('generated sheet unreadable');
      const key = demoAnswerKey(read.data.shift);
      for (let q = 0; q < 150; q++) {
        total++;
        if (read.data.responses[q] === key[q]) correct++;
      }
    }
    expect(correct / total).toBeGreaterThan(0.7);
    expect(correct / total).toBeLessThan(0.9);
  });

  it('draws the same bytes asynchronously, yielding to the event loop', async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ candidateId: `B${String(i + 1).padStart(7, '0')}`, shift: ((i % 3) + 1) as 1 | 2 | 3 }));
    const spec = { hubId: 'HUB01', batchId: 'B1', seed: 5, sheets: many, correctRate: 0.7 };
    let ticks = 0;
    const timer = setInterval(() => ticks++, 0);
    const drawn = await generateBatchAsync(spec);
    clearInterval(timer);
    expect(drawn.map((s) => sha(s.png))).toEqual(generateBatch(spec).map((s) => sha(s.png)));
    expect(ticks).toBeGreaterThan(0);
  });
});
