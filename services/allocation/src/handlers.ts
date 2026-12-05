import type { ApplicantRegistered, EventHandler, FeePaid, FeeWaived } from '@ph/shared';
import { applicantProj } from './db/schema.js';

/** Events can arrive in any order across streams: each one upserts only the columns it owns. */
export function handlers(): Record<string, EventHandler> {
  const feeOk: EventHandler = async (payload: FeePaid | FeeWaived, _env, tx) => {
    await tx.insert(applicantProj).values({ applicantId: payload.applicantId, feeOk: true }).onConflictDoUpdate({ target: applicantProj.applicantId, set: { feeOk: true } });
  };
  return {
    'applicant.registered': async (p: ApplicantRegistered, _env, tx) => {
      const cols = { appliedAt: p.appliedAt, prefs: p.districtPrefs, needsGroundFloor: p.needsGroundFloor, needsScribe: p.needsScribe, registered: true };
      await tx.insert(applicantProj).values({ applicantId: p.applicantId, ...cols }).onConflictDoUpdate({ target: applicantProj.applicantId, set: cols });
    },
    'fee.paid': feeOk,
    'fee.waived': feeOk,
  };
}
