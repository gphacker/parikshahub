import { createHash } from 'node:crypto';
import { mulberry32 } from '@ph/shared';
import { demoAnswerKey, encodeSheet, QUESTIONS } from '@ph/sheet-codec';

export interface SheetSpec {
  candidateId: string;
  shift: 1 | 2 | 3;
}

export interface GeneratedSheet extends SheetSpec {
  sheetId: string;
  png: Buffer;
  sha256: string;
}

export interface BatchSpec {
  hubId: string;
  batchId: string;
  seed: number;
  sheets: SheetSpec[];
  /** Share of questions answered with the demo key's option. */
  correctRate: number;
  /** Every n-th sheet is drawn without readable marks. */
  unreadableEvery?: number;
  /** These sheets are uploaded as truncated (corrupt) PNG bytes. */
  corruptSheetIds?: string[];
}

const OPTIONS = 'ABCD';
const BLANK_SHARE_OF_WRONG = 0.25;

export const sheetIdFor = (s: SheetSpec) => `S${s.shift}-${s.candidateId}`;
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function responsesFor(rand: () => number, shift: 1 | 2 | 3, correctRate: number): string {
  const key = demoAnswerKey(shift);
  let out = '';
  for (let q = 0; q < QUESTIONS; q++) {
    if (rand() < correctRate) out += key[q];
    else if (rand() < BLANK_SHARE_OF_WRONG) out += '-';
    else {
      const wrong = OPTIONS.replace(key[q]!, '');
      out += wrong[Math.floor(rand() * wrong.length)];
    }
  }
  return out;
}

const YIELD_EVERY = 50;

/** Draws the sheets of a batch one at a time, in order; deterministic per seed. */
function sheetMaker(spec: BatchSpec): (s: SheetSpec, i: number) => GeneratedSheet {
  const rand = mulberry32(spec.seed);
  const corrupt = new Set(spec.corruptSheetIds ?? []);
  return (s, i) => {
    const sheetId = sheetIdFor(s);
    const responses = responsesFor(rand, s.shift, spec.correctRate);
    const unreadable = spec.unreadableEvery !== undefined && spec.unreadableEvery > 0 && (i + 1) % spec.unreadableEvery === 0;
    let png = encodeSheet({ sheetId, candidateId: s.candidateId, shift: s.shift, responses }, { unreadable });
    if (corrupt.has(sheetId)) png = png.subarray(0, Math.floor(png.length / 2));
    return { ...s, sheetId, png, sha256: sha256(png) };
  };
}

/** Deterministic per seed: the same spec always yields byte-identical sheets. */
export function generateBatch(spec: BatchSpec): GeneratedSheet[] {
  return spec.sheets.map(sheetMaker(spec));
}

/** generateBatch without blocking the event loop (a few thousand sheets take about a minute to draw). */
export async function generateBatchAsync(spec: BatchSpec): Promise<GeneratedSheet[]> {
  const make = sheetMaker(spec);
  const out: GeneratedSheet[] = [];
  for (let i = 0; i < spec.sheets.length; i++) {
    out.push(make(spec.sheets[i]!, i));
    if ((i + 1) % YIELD_EVERY === 0) await new Promise<void>((r) => setImmediate(r));
  }
  return out;
}
