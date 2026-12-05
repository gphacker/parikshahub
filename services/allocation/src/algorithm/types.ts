export interface ApplicantIn {
  applicantId: string;
  appliedAt: string;
  prefs: [string, string, string];
  needsGroundFloor: boolean;
  needsScribe: boolean;
}

/** One centre in one shift. Seat tiers: scribe 1..scribeCapacity, ground floor ..groundFloorCapacity, upper ..capacity. */
export interface CentreShiftIn {
  centreId: string;
  centreCode: string;
  districtId: string;
  shift: 1 | 2 | 3;
  capacity: number;
  groundFloorCapacity: number;
  scribeCapacity: number;
}

export interface SeatOut {
  applicantId: string;
  centreId: string;
  centreCode: string;
  districtId: string;
  shift: 1 | 2 | 3;
  seatNo: number;
  viaFallbackDistrict: boolean;
}

export type AllocationResult = { ok: true; seats: SeatOut[]; outputHash: string } | { ok: false; reasons: string[] };

export const ALGORITHM_VERSION = 'alloc-v1';
