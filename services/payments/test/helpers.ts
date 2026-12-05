import type { AddressInfo } from 'node:net';
import { Redis } from 'ioredis';
import { makeEnvelope, readSecret, signToken, STREAMS, type Clock } from '@ph/shared';
import { createGatewaySim } from '../../../simulators/gateway-sim/src/app.js';
import { start, type Started } from '../src/app.js';

export const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379');
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const simAdminKey = () => readSecret('sim-admin');
const realClock: Clock = { now: () => new Date(), set: async () => {}, close: async () => {} };

export async function until<T>(fn: () => Promise<T | undefined | false>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error('condition not reached');
}

export const newApplicantId = () => `A9${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
export const candidateToken = (id: string) => signToken({ sub: id, role: 'candidate' });
export const opsToken = () => signToken({ sub: 'ops', role: 'ops' });

export async function publishRegistered(applicantId: string, waiverEligible = false) {
  const env = makeEnvelope(
    'applicant.registered',
    1,
    applicantId,
    {
      applicantId,
      name: 'Test',
      dob: '2000-01-01',
      districtPrefs: ['D01', 'D02', 'D03'],
      needsGroundFloor: false,
      needsScribe: false,
      waiverEligible,
      appliedAt: new Date().toISOString(),
      photo: { key: 'placeholder/1.png', version: 1 },
    },
    realClock,
  );
  await redis.xadd(STREAMS.registration, '*', 'env', JSON.stringify(env));
}

export async function startStack() {
  const sim = await createGatewaySim({ redis });
  const simServer = sim.app.listen(0);
  const gatewayUrl = `http://127.0.0.1:${(simServer.address() as AddressInfo).port}`;
  const svc: Started = await start({ listen: true, port: 0, gatewayUrl, reconcileIntervalMs: 200 });
  return {
    sim,
    svc,
    gatewayUrl,
    async stop() {
      await svc.stop();
      await sim.stop();
      simServer.close();
    },
  };
}

export async function setGatewayFaults(gatewayUrl: string, faults: Record<string, unknown> | null) {
  const headers = { 'content-type': 'application/json', 'x-sim-admin': simAdminKey() };
  await fetch(`${gatewayUrl}/admin/faults`, { method: 'DELETE', headers });
  await fetch(`${gatewayUrl}/admin/faults`, { method: 'PUT', headers, body: JSON.stringify({ captureDelayMs: 50, ...(faults ?? {}) }) });
}
