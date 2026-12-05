import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { newId } from '@ph/shared';
import { settle } from '../src/settle.js';
import { newApplicantId, publishRegistered, setGatewayFaults, sleep, startStack, until } from './helpers.js';

let stack: Awaited<ReturnType<typeof startStack>>;
const deadCallback = 'http://127.0.0.1:9/unreachable';

beforeAll(async () => {
  stack = await startStack();
  await setGatewayFaults(stack.gatewayUrl, null);
});
afterAll(async () => stack.stop());

async function openIntent(applicantId: string, intentId = newId()) {
  await stack.svc.db.execute(sql`INSERT INTO payments.intent (intent_id, applicant_id, status, amount_paise, created_at, updated_at)
    VALUES (${intentId}, ${applicantId}, 'PENDING', 50000, now(), now())`);
  await fetch(`${stack.gatewayUrl}/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ orderId: intentId, amountPaise: 50000, callbackUrl: deadCallback }),
  });
  return intentId;
}
const count = async (q: ReturnType<typeof sql>) => Number(((await stack.svc.db.execute(q)).rows[0] as { n: string }).n);

describe('settle', () => {
  it('captures once when two settles race on one successful order', async () => {
    const applicantId = newApplicantId();
    await publishRegistered(applicantId);
    await until(async () => (await count(sql`SELECT count(*) n FROM payments.fee_account WHERE applicant_id = ${applicantId}`)) === 1);
    const intentId = await openIntent(applicantId);
    await sleep(300);
    await Promise.all([settle(stack.svc.deps, intentId), settle(stack.svc.deps, intentId)]);
    expect(await count(sql`SELECT count(*) n FROM payments.capture WHERE applicant_id = ${applicantId}`)).toBe(1);
    expect(await count(sql`SELECT count(*) n FROM payments.outbox WHERE envelope->>'type' = 'fee.paid' AND envelope->>'aggregateId' = ${applicantId}`)).toBe(1);
  });

  it('raises an alarm instead of a second fee when another intent was already captured', async () => {
    const applicantId = newApplicantId();
    await publishRegistered(applicantId);
    await until(async () => (await count(sql`SELECT count(*) n FROM payments.fee_account WHERE applicant_id = ${applicantId}`)) === 1);
    const first = await openIntent(applicantId);
    await sleep(300);
    await settle(stack.svc.deps, first);
    const second = await openIntent(applicantId);
    await sleep(300);
    await settle(stack.svc.deps, second);
    expect(await count(sql`SELECT count(*) n FROM payments.alarm WHERE kind = 'double_capture' AND detail->>'intentId' = ${second}`)).toBe(1);
    expect(await count(sql`SELECT count(*) n FROM payments.outbox WHERE envelope->>'type' = 'fee.paid' AND envelope->>'aggregateId' = ${applicantId}`)).toBe(1);
  });

  it('alarms when the gateway captures an expired intent after another intent was paid', async () => {
    const applicantId = newApplicantId();
    await publishRegistered(applicantId);
    await until(async () => (await count(sql`SELECT count(*) n FROM payments.fee_account WHERE applicant_id = ${applicantId}`)) === 1);
    const paid = await openIntent(applicantId);
    await sleep(300);
    await settle(stack.svc.deps, paid);
    const late = await openIntent(applicantId);
    await sleep(300);
    await stack.svc.db.execute(sql`UPDATE payments.intent SET status = 'EXPIRED' WHERE intent_id = ${late}`);
    await settle(stack.svc.deps, late);
    expect(await count(sql`SELECT count(*) n FROM payments.alarm WHERE kind = 'double_capture' AND detail->>'intentId' = ${late}`)).toBe(1);
    expect(await count(sql`SELECT count(*) n FROM payments.outbox WHERE envelope->>'type' = 'fee.paid' AND envelope->>'aggregateId' = ${applicantId}`)).toBe(1);
  });

  it('pays the fee when the gateway captures an expired intent and nothing else was paid', async () => {
    const applicantId = newApplicantId();
    await publishRegistered(applicantId);
    await until(async () => (await count(sql`SELECT count(*) n FROM payments.fee_account WHERE applicant_id = ${applicantId}`)) === 1);
    const late = await openIntent(applicantId);
    await sleep(300);
    await stack.svc.db.execute(sql`UPDATE payments.intent SET status = 'EXPIRED' WHERE intent_id = ${late}`);
    await settle(stack.svc.deps, late);
    expect(await count(sql`SELECT count(*) n FROM payments.fee_account WHERE applicant_id = ${applicantId} AND status = 'PAID'`)).toBe(1);
    expect(await count(sql`SELECT count(*) n FROM payments.intent WHERE intent_id = ${late} AND status = 'PAID'`)).toBe(1);
  });

  it('leaves the intent pending while the gateway says PENDING', async () => {
    const applicantId = newApplicantId();
    await publishRegistered(applicantId);
    await until(async () => (await count(sql`SELECT count(*) n FROM payments.fee_account WHERE applicant_id = ${applicantId}`)) === 1);
    await setGatewayFaults(stack.gatewayUrl, { captureDelayMs: 60_000 });
    const intentId = await openIntent(applicantId);
    await settle(stack.svc.deps, intentId);
    const [row] = (await stack.svc.db.execute(sql`SELECT status FROM payments.intent WHERE intent_id = ${intentId}`)).rows as Array<{ status: string }>;
    expect(row!.status).toBe('PENDING');
    await setGatewayFaults(stack.gatewayUrl, null);
  });
});
