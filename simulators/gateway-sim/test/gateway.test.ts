import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readSecret } from '@ph/shared';
import { createGatewaySim, type GatewaySim } from '../src/app.js';

const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379');
const adminKey = readSecret('sim-admin');
const received: Array<{ body: string; signature: string }> = [];
let sim: GatewaySim;
let callbackUrl: string;
let sinkServer: ReturnType<express.Express['listen']>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const orderId = () => `ord-${Math.random().toString(36).slice(2)}`;
const admin = (r: request.Test) => r.set('X-Sim-Admin', adminKey);
const forOrder = (id: string) => received.filter((c) => JSON.parse(c.body).orderId === id);

beforeAll(async () => {
  const sink = express();
  sink.post('/cb', express.text({ type: '*/*' }), (req, res) => {
    received.push({ body: req.body as string, signature: req.header('x-gateway-signature') ?? '' });
    res.sendStatus(200);
  });
  sinkServer = sink.listen(0);
  callbackUrl = `http://127.0.0.1:${(sinkServer.address() as AddressInfo).port}/cb`;
  sim = await createGatewaySim({ redis });
});
beforeEach(async () => {
  await admin(request(sim.app).delete('/admin/faults')).expect(204);
  await admin(request(sim.app).put('/admin/faults')).send({ captureDelayMs: 50 }).expect(204);
});
afterAll(async () => {
  await sim.stop();
  sinkServer.close();
  redis.disconnect();
});

describe('gateway simulator', () => {
  it('creates an order once however often it is requested', async () => {
    const id = orderId();
    const a = await request(sim.app).post('/orders').send({ orderId: id, amountPaise: 50000, callbackUrl }).expect(201);
    const b = await request(sim.app).post('/orders').send({ orderId: id, amountPaise: 50000, callbackUrl }).expect(201);
    expect(b.body.gatewayTxnId).toBe(a.body.gatewayTxnId);
    await sleep(400);
    const orders = await admin(request(sim.app).get('/admin/orders')).expect(200);
    expect(orders.body.filter((o: { orderId: string }) => o.orderId === id)).toEqual([
      expect.objectContaining({ orderId: id, status: 'SUCCESS', captureCount: 1 }),
    ]);
    expect(forOrder(id)).toHaveLength(1);
  });

  it('sends a signed duplicate callback when told to', async () => {
    await admin(request(sim.app).put('/admin/faults')).send({ duplicateCallback: 1 }).expect(204);
    const id = orderId();
    await request(sim.app).post('/orders').send({ orderId: id, amountPaise: 50000, callbackUrl }).expect(201);
    await sleep(400);
    const calls = forOrder(id);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.body).toBe(calls[1]!.body);
    const expected = createHmac('sha256', readSecret('gateway')).update(calls[0]!.body).digest('hex');
    expect(calls[0]!.signature).toBe(expected);
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ orderId: id, status: 'SUCCESS', amountPaise: 50000 });
  });

  it('holds one callback copy until told to deliver it', async () => {
    await admin(request(sim.app).put('/admin/faults')).send({ holdOneCallback: true }).expect(204);
    const id = orderId();
    await request(sim.app).post('/orders').send({ orderId: id, amountPaise: 50000, callbackUrl }).expect(201);
    await sleep(400);
    expect(forOrder(id)).toHaveLength(1);
    await admin(request(sim.app).post('/admin/deliver-held')).expect(200);
    await sleep(200);
    expect(forOrder(id)).toHaveLength(2);
  });

  it('answers status queries with PENDING while disagreeing, then the truth', async () => {
    const id = orderId();
    await request(sim.app).post('/orders').send({ orderId: id, amountPaise: 50000, callbackUrl }).expect(201);
    await sleep(300);
    await admin(request(sim.app).put('/admin/faults')).send({ statusDisagreesFor: 2 }).expect(204);
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await request(sim.app).get(`/orders/${id}`).expect(200)).body.status);
    expect(statuses).toEqual(['PENDING', 'PENDING', 'SUCCESS']);
  });

  it('reports an unknown order as NOT_FOUND', async () => {
    const res = await request(sim.app).get(`/orders/${orderId()}`).expect(200);
    expect(res.body.status).toBe('NOT_FOUND');
  });

  it('can be slow to answer order creation while still creating the order', async () => {
    await admin(request(sim.app).put('/admin/faults')).send({ timeoutOnCreate: true, createDelayMs: 1500 }).expect(204);
    const id = orderId();
    const started = Date.now();
    await request(sim.app).post('/orders').send({ orderId: id, amountPaise: 50000, callbackUrl }).expect(201);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1400);
  });

  it('rejects admin calls without the admin key', async () => {
    await request(sim.app).get('/admin/orders').expect(401);
  });
});
