import { scoreQuestion } from './score.js';
import type { ShiftKey } from './types.js';

export interface KeyDiffItem {
  qNo: number;
  answer: string;
  before: { correct: string[]; dropped: boolean; quarters: number };
  after: { correct: string[]; dropped: boolean; quarters: number };
  deltaQuarters: number;
  reason: 'key_changed' | 'dropped' | 'undropped';
}

const sameOptions = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/** Why a candidate's marks moved between two keys: one line per question whose key item changed. */
export function keyDiff(responses: string, before: ShiftKey, after: ShiftKey): KeyDiffItem[] {
  const out: KeyDiffItem[] = [];
  before.forEach((b, i) => {
    const a = after[i]!;
    if (a.dropped === b.dropped && sameOptions(a.correct, b.correct)) return;
    const answer = responses[i]!;
    const was = scoreQuestion(answer, b).quarters;
    const now = scoreQuestion(answer, a).quarters;
    out.push({
      qNo: b.qNo,
      answer,
      before: { correct: b.correct, dropped: b.dropped, quarters: was },
      after: { correct: a.correct, dropped: a.dropped, quarters: now },
      deltaQuarters: now - was,
      reason: a.dropped && !b.dropped ? 'dropped' : b.dropped && !a.dropped ? 'undropped' : 'key_changed',
    });
  });
  return out;
}
