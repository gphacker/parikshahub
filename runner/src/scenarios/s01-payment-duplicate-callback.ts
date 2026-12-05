import { expectStatus } from '../client.js';
import { seedApplicants } from '../seed.js';
import type { Scenario } from './types.js';

const HOUR_MS = 3_600_000;
const LATE_CALLBACK_SETTLE_MS = 5000;
/** Capture lands after both create calls (each waits out the 3 s client timeout), so the retry meets a PENDING intent. */
const CAPTURE_DELAY_MS = 10_000;

/**
 * Scenario 1: the gateway times out on create, sends a duplicate callback and holds one back,
 * the candidate retries, and the held callback arrives an hour later. Exactly one charge must result.
 */
export const s01: Scenario = {
  id: 1,
  title: 'payment: timeout, retry, duplicate and late callbacks',
  defaultScale: 1,
  invariants: [1],
  async run(ctx) {
    const [applicantId] = await seedApplicants(ctx, 1, { waiverEligible: false });
    const fee = (path = `/applicants/${applicantId}/fee`) => ctx.api.payments.request<{ status: string }>('GET', path);
    await ctx.waitFor('fee account', async () => ((await fee()).status === 200 ? true : undefined));

    await ctx.sims.gateway.setFaults({ timeoutOnCreate: true, duplicateCallback: 1, holdOneCallback: true, captureDelayMs: CAPTURE_DELAY_MS });
    const intentPath = `/applicants/${applicantId}/intents`;
    const first = expectStatus(await ctx.api.payments.request<{ intentId: string }>('POST', intentPath), [202], 'create intent (gateway times out)');
    const retry = expectStatus(await ctx.api.payments.request<{ intentId: string }>('POST', intentPath), [200, 202], 'retry create intent');
    if (retry.body.intentId !== first.body.intentId) {
      throw new Error(`retry opened a second intent: ${first.body.intentId} then ${retry.body.intentId}`);
    }
    ctx.log.info({ applicantId, intentId: first.body.intentId }, 'intent created; waiting for payment');

    await ctx.waitFor('fee PAID', async () => ((await fee()).body.status === 'PAID' ? true : undefined), 90_000);
    await ctx.clock.advance(HOUR_MS);
    expectStatus(await ctx.sims.gateway.request('POST', '/admin/deliver-held'), [200], 'deliver held callback');
    await ctx.sleep(LATE_CALLBACK_SETTLE_MS);
  },
};
