import { createHmac } from 'node:crypto';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { newId, readSecret } from '@ph/shared';
import { candidateToken, newApplicantId, opsToken, publishRegistered, setGatewayFaults, sleep, startStack, until } from './helpers.js';

let stack: Awaited<ReturnType<typeof startStack>>;
const app = () => stack.svc.app;

beforeAll(async () => {
  stack = await startStack();
  await setGatewayFaults(stack.gatewayUrl, null);
});
afterEach(async () => {
  await setGatewayFaults(stack.gatewayUrl, null);
  await stack.svc.deps.clock.set(null);
});
afterAll(async () => stack.stop());

const rows = async <T>(q: ReturnType<typeof sql>) => (await stack.svc.db.execute(q)).rows as T[];

async function registered(waiver = false) {
  const id = newApplicantId();
  await publishRegistered(id, waiver);
  await until(async () => (await rows(sql`SELECT 1 FROM payments.fee_account WHERE applicant_id = ${id}`)).length === 1);
  return id;
}
const feeStatus = async (id: string) =>
  (await request(app()).get(`/applicants/${id}/fee`).set('Authorization', `Bearer ${await candidateToken(id)}`)).body.status;

describe('payment routes', () => {
  it('returns the same intent when the candidate retries', async () => {
    const id = await registered();
    const token = await candidateToken(id);
    const a = await request(app()).post(`/applicants/${id}/intents`).set('Authorization', `Bearer ${token}`).expect(201);
    const b = await request(app()).post(`/applicants/${id}/intents`).set('Authorization', `Bearer ${token}`);
    expect(b.body.intentId).toBe(a.body.intentId);
  });

  it('pays once even when the gateway sends three identical callbacks', async () => {
    await setGatewayFaults(stack.gatewayUrl, { duplicateCallback: 2 });
    const id = await registered();
    await request(app()).post(`/applicants/${id}/intents`).set('Authorization', `Bearer ${await candidateToken(id)}`).expect(201);
    await until(async () => (await feeStatus(id)) === 'PAID');
    await sleep(500);
    expect(await rows(sql`SELECT * FROM payments.raw_callback rc JOIN payments.intent i ON i.intent_id::text = rc.order_id WHERE i.applicant_id = ${id}`)).toHaveLength(1);
    expect(await rows(sql`SELECT * FROM payments.capture WHERE applicant_id = ${id}`)).toHaveLength(1);
  });

  it('rejects a callback with a bad signature and stores nothing', async () => {
    const body = JSON.stringify({ orderId: newId(), gatewayTxnId: 'txn_forged', status: 'SUCCESS', amountPaise: 50000 });
    await request(app()).post('/gateway/callback').set('content-type', 'application/json').set('x-gateway-signature', 'deadbeef').send(body).expect(401);
    expect(await rows(sql`SELECT * FROM payments.raw_callback WHERE gateway_txn_id = 'txn_forged'`)).toHaveLength(0);
  });

  it('accepts a correctly signed callback', async () => {
    const body = JSON.stringify({ orderId: newId(), gatewayTxnId: `txn_${newId()}`, status: 'SUCCESS', amountPaise: 50000 });
    const signature = createHmac('sha256', readSecret('gateway')).update(body).digest('hex');
    await request(app()).post('/gateway/callback').set('content-type', 'application/json').set('x-gateway-signature', signature).send(body).expect(200);
  });

  it("forbids a candidate from reading another candidate's fee", async () => {
    const a = await registered();
    const b = await registered();
    const res = await request(app()).get(`/applicants/${b}/fee`).set('Authorization', `Bearer ${await candidateToken(a)}`).expect(403);
    expect(res.body).not.toHaveProperty('status');
  });

  it('answers 202 and keeps the intent pending when the gateway times out', async () => {
    await setGatewayFaults(stack.gatewayUrl, { timeoutOnCreate: true, createDelayMs: 10_000, captureDelayMs: 60_000 });
    const id = await registered();
    const started = Date.now();
    const res = await request(app()).post(`/applicants/${id}/intents`).set('Authorization', `Bearer ${await candidateToken(id)}`).expect(202);
    expect(Date.now() - started).toBeLessThan(4000);
    expect(res.body.status).toBe('PENDING');
  });

  it('settles a stale pending intent through the reconciler once time moves on', async () => {
    const id = await registered();
    const intentId = newId();
    await stack.svc.db.execute(sql`INSERT INTO payments.intent (intent_id, applicant_id, status, amount_paise, created_at, updated_at)
      VALUES (${intentId}, ${id}, 'PENDING', 50000, now(), now())`);
    await fetch(`${stack.gatewayUrl}/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderId: intentId, amountPaise: 50000, callbackUrl: 'http://127.0.0.1:9/nowhere' }),
    });
    await sleep(1000);
    expect(await feeStatus(id)).toBe('UNPAID');
    await request(app()).put('/admin/clock').set('Authorization', `Bearer ${await opsToken()}`).send({ mode: 'offset', offsetMs: 130_000 }).expect(204);
    await until(async () => (await feeStatus(id)) === 'PAID', 10_000);
  });

  it('refuses a payment for a waived applicant', async () => {
    const id = await registered(true);
    await request(app()).post(`/applicants/${id}/intents`).set('Authorization', `Bearer ${await candidateToken(id)}`).expect(409);
    expect(await feeStatus(id)).toBe('WAIVED');
  });
});
