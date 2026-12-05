/** The exam's 30 districts, D01–D30. Mirrors DISTRICTS in packages/shared/src/catalog.ts; registration validates against that. */
export const DISTRICT_COUNT = 30;
export const DISTRICTS: readonly string[] = Array.from({ length: DISTRICT_COUNT }, (_, i) => `D${String(i + 1).padStart(2, '0')}`);
