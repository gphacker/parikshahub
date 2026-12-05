import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSecret } from '@ph/shared';
import { createHubSim } from '../src/app.js';

const LOGIN_DELAY_MS = 1000;
const listen = (s: Server) => new Promise<string>((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

let registration: Server;
let sim: Server;
let base: string;

async function call(method: string, path: string, body?: object) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-sim-admin': readSecret('sim-admin') },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as { runId?: string; state?: string } };
}

beforeAll(async () => {
  // A registration service whose logins always fail, slowly: every hub run ends BROKEN about a second in.
  registration = createServer((_req, res) => setTimeout(() => res.writeHead(500).end('{}'), LOGIN_DELAY_MS));
  const loginBase = await listen(registration);
  sim = createServer(createHubSim({ loginUrl: `${loginBase}/auth/login`, scanningUrl: 'http://127.0.0.1:1' }).app);
  base = await listen(sim);
});
afterAll(() => {
  sim.close();
  registration.close();
});

describe('hub runs', () => {
  it('reports RUNNING as soon as a broken run is resumed', async () => {
    const started = await call('POST', '/admin/runs', { hubId: 'HUB01', batchId: 'B-t', seed: 1, sheets: [{ candidateId: 'A1', shift: 1 }] });
    expect(started.status).toBe(201);
    const runId = started.body.runId!;
    const deadline = Date.now() + 10_000;
    while ((await call('GET', `/admin/runs/${runId}`)).body.state !== 'BROKEN') {
      if (Date.now() > deadline) throw new Error('run never broke');
      await new Promise((r) => setTimeout(r, 100));
    }
    expect((await call('POST', `/admin/runs/${runId}/resume`)).status).toBe(202);
    expect((await call('GET', `/admin/runs/${runId}`)).body.state).toBe('RUNNING');
  });
});
