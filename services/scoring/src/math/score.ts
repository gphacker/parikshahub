import { BLANK, QUARTERS_CORRECT, QUARTERS_WRONG, type KeyItem, type ShiftKey } from './types.js';

export type Outcome = 'correct' | 'wrong' | 'blank' | 'dropped';

export interface QuestionScore {
  qNo: number;
  answer: string;
  outcome: Outcome;
  quarters: 4 | -1 | 0;
}

export interface SheetScore {
  rawQuarters: number;
  correct: number;
  wrong: number;
  blank: number;
  perQuestion: QuestionScore[];
}

export function scoreQuestion(answer: string, item: KeyItem): QuestionScore {
  const outcome: Outcome = item.dropped ? 'dropped' : answer === BLANK ? 'blank' : item.correct.includes(answer) ? 'correct' : 'wrong';
  const quarters = outcome === 'dropped' || outcome === 'correct' ? QUARTERS_CORRECT : outcome === 'wrong' ? QUARTERS_WRONG : 0;
  return { qNo: item.qNo, answer, outcome, quarters };
}

/** +1 per correct answer, −0.25 per wrong one, 0 for a blank, +1 for a dropped question whatever was marked. */
export function scoreSheet(responses: string, key: ShiftKey): SheetScore {
  if (responses.length !== key.length) throw new Error(`responses have ${responses.length} marks for a ${key.length}-question key`);
  const perQuestion = key.map((item, i) => scoreQuestion(responses[i]!, item));
  const count = (o: Outcome) => perQuestion.filter((q) => q.outcome === o).length;
  return {
    rawQuarters: perQuestion.reduce((sum, q) => sum + q.quarters, 0),
    correct: count('correct'),
    wrong: count('wrong'),
    blank: count('blank'),
    perQuestion,
  };
}
