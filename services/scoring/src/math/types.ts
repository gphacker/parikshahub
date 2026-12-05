export interface KeyItem {
  /** 1..150 */
  qNo: number;
  /** Options accepted as correct; more than one is allowed. */
  correct: string[];
  /** A dropped question gives every candidate full marks for it. */
  dropped: boolean;
}

/** The 150 key items of one shift, in question order. */
export type ShiftKey = KeyItem[];

export type Shift = 1 | 2 | 3;
export const SHIFTS: readonly Shift[] = [1, 2, 3];

/** Marks are kept in quarters so every sum is an exact integer: +1 mark = 4, −0.25 = −1. */
export const QUARTERS_CORRECT = 4;
export const QUARTERS_WRONG = -1;
export const QUARTERS_PER_MARK = 4;
export const BLANK = '-';
