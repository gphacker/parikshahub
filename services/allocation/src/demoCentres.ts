import { sql } from 'drizzle-orm';
import { DISTRICTS, mulberry32, type Db } from '@ph/shared';
import type { CentreShiftIn } from './algorithm/types.js';
import { centreShift, districtNearest } from './db/schema.js';

const CENTRES_PER_DISTRICT = 15;
const CAPACITY_SEED = 2026;
const MIN_CAPACITY = 200;
const CAPACITY_SPREAD = 1001; // 200..1200
const GROUND_FLOOR_SHARE = 0.2;
const SCRIBE_SHARE = 0.02;
const SHIFTS = [1, 2, 3] as const;

const pad = (n: number, w: number) => String(n).padStart(w, '0');

/** 450 demo centres (15 per district) with seeded capacities; every centre runs all three shifts. */
export function demoCentres(capacityFactor = 1): CentreShiftIn[] {
  const rand = mulberry32(CAPACITY_SEED);
  const out: CentreShiftIn[] = [];
  DISTRICTS.forEach((districtId, d) => {
    for (let j = 0; j < CENTRES_PER_DISTRICT; j++) {
      const base = MIN_CAPACITY + Math.floor(rand() * CAPACITY_SPREAD);
      const capacity = Math.max(1, Math.round(base * capacityFactor));
      const scribeCapacity = Math.min(capacity, Math.max(1, Math.floor(capacity * SCRIBE_SHARE)));
      const groundFloorCapacity = Math.max(scribeCapacity, Math.floor(capacity * GROUND_FLOOR_SHARE));
      const centreId = `C${pad(d * CENTRES_PER_DISTRICT + j + 1, 3)}`;
      const centreCode = `${districtId}-${pad(j + 1, 2)}`;
      for (const shift of SHIFTS) out.push({ centreId, centreCode, districtId, shift, capacity, groundFloorCapacity, scribeCapacity });
    }
  });
  return out;
}

/** Every other district, nearest first around a ring: k+1, k-1, k+2, k-2, ... */
export function ringNearest(): Record<string, string[]> {
  const n = DISTRICTS.length;
  return Object.fromEntries(
    DISTRICTS.map((districtId, k) => {
      const order: string[] = [];
      for (let step = 1; order.length < n - 1; step++) {
        for (const idx of [(k + step) % n, (k - step + n) % n]) {
          const other = DISTRICTS[idx]!;
          if (other !== districtId && !order.includes(other)) order.push(other);
        }
      }
      return [districtId, order];
    }),
  );
}

/** Serialises demo-centre writes: the API and the worker both ensure centres at start. */
const DEMO_CENTRES_LOCK = 7_310_001;

async function replaceDemoCentres(db: Db, capacityFactor: number, onlyIfEmpty: boolean): Promise<{ centreShifts: number; totalCapacity: number }> {
  const rows = demoCentres(capacityFactor);
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${DEMO_CENTRES_LOCK})`);
    if (onlyIfEmpty) {
      const [row] = (await tx.execute<{ n: string }>(sql`SELECT count(*) AS n FROM allocation.centre_shift`)).rows;
      if (Number(row!.n) > 0) return;
    }
    await tx.delete(centreShift);
    await tx.delete(districtNearest);
    await tx.insert(centreShift).values(rows);
    await tx.insert(districtNearest).values(Object.entries(ringNearest()).map(([districtId, nearest]) => ({ districtId, nearest })));
  });
  return { centreShifts: rows.length, totalCapacity: rows.reduce((sum, r) => sum + r.capacity, 0) };
}

export async function loadDemoCentres(db: Db, capacityFactor = 1): Promise<{ centreShifts: number; totalCapacity: number }> {
  return replaceDemoCentres(db, capacityFactor, false);
}

export async function ensureDemoCentres(db: Db): Promise<void> {
  await replaceDemoCentres(db, 1, true);
}
