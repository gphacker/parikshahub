import { Redis } from 'ioredis';
import pg from 'pg';
import { createClock, logger, mulberry32, readSecret, setFault, type Clock, type ClockOverride } from '@ph/shared';
import { expectStatus, serviceClient, type ServiceClient } from './client.js';

/** Everything a scenario or invariant may touch. The database handle is read-only (runner_ro). */
export interface Ctx {
  scenarioId: number;
  seed: number;
  scale: number;
  rand: () => number;
  api: { registration: ServiceClient; payments: ServiceClient; allocation: ServiceClient; scoring: ServiceClient };
  sims: { gateway: SimClient; hub: SimClient };
  db: pg.Pool;
  clock: { set(o: ClockOverride): Promise<void>; advance(ms: number): Promise<void>; reset(): Promise<void> };
  faults: { crashAfter(worker: string, n: number | null): Promise<void>; armed(worker: string): Promise<boolean> };
  waitFor<T>(label: string, fn: () => Promise<T | undefined>, timeoutMs?: number): Promise<T>;
  sleep(ms: number): Promise<void>;
  log: typeof logger;
}

export interface SimClient extends ServiceClient {
  setFaults(faults: Record<string, unknown>): Promise<void>;
  clearFaults(): Promise<void>;
}

const OPS_USER = { username: 'ops', password: 'ops-demo' };
const WAIT_POLL_MS = 250;
const DEFAULT_WAIT_MS = 60_000;

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing environment variable ${name}`);
  return value;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitFor<T>(label: string, fn: () => Promise<T | undefined>, timeoutMs = DEFAULT_WAIT_MS): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value !== undefined) return value;
    } catch (err) {
      lastError = err;
    }
    await sleep(WAIT_POLL_MS);
  }
  throw new Error(`timed out after ${timeoutMs} ms waiting for ${label}${lastError ? `: ${String(lastError)}` : ''}`);
}

function simClient(baseUrl: string, correlationId: string): SimClient {
  const adminKey = readSecret('sim-admin');
  const base = serviceClient(baseUrl, { correlationId });
  const admin = { headers: { 'x-sim-admin': adminKey } };
  return {
    ...base,
    request: (method, path, body, opts) => base.request(method, path, body, { ...admin, ...opts, headers: { ...admin.headers, ...opts?.headers } }),
    async setFaults(faults) {
      expectStatus(await base.request('PUT', '/admin/faults', faults, admin), [204], 'gateway set faults');
    },
    async clearFaults() {
      expectStatus(await base.request('DELETE', '/admin/faults', undefined, admin), [204], 'gateway clear faults');
    },
  };
}

export interface OpenCtx {
  ctx: Ctx;
  close(): Promise<void>;
}

export async function openCtx(scenarioId: number, { seed, scale }: { seed: number; scale: number }): Promise<OpenCtx> {
  const correlationId = `scn-${scenarioId}-${seed}`;
  const redis = new Redis(requireEnv('REDIS_URL'), { lazyConnect: false });
  const clock: Clock = await createClock(redis.duplicate());
  const db = new pg.Pool({ connectionString: requireEnv('DATABASE_URL'), max: 4 });
  let opsToken: string | undefined;
  const token = () => opsToken;
  const api = {
    registration: serviceClient(requireEnv('REGISTRATION_URL'), { correlationId, token }),
    payments: serviceClient(requireEnv('PAYMENTS_URL'), { correlationId, token }),
    allocation: serviceClient(requireEnv('ALLOCATION_URL'), { correlationId, token }),
    scoring: serviceClient(requireEnv('SCORING_URL'), { correlationId, token }),
  };
  const login = expectStatus(await api.registration.request<{ token: string }>('POST', '/auth/login', OPS_USER), [200], 'ops login');
  opsToken = login.body.token;

  const ctx: Ctx = {
    scenarioId,
    seed,
    scale,
    rand: mulberry32(seed),
    api,
    sims: { gateway: simClient(requireEnv('GATEWAY_SIM_URL'), correlationId), hub: simClient(requireEnv('HUB_SIM_URL'), correlationId) },
    db,
    clock: {
      set: (o) => clock.set(o),
      async advance(ms) {
        const current = clock.now().getTime() - Date.now();
        await clock.set({ mode: 'offset', offsetMs: current + ms });
      },
      reset: () => clock.set(null),
    },
    faults: {
      crashAfter: (worker, n) => setFault(redis, worker, n),
      armed: async (worker) => (await redis.exists(`fault:${worker}:crashAfterN`)) === 1,
    },
    waitFor,
    sleep,
    log: logger.child({ scenario: scenarioId, seed }),
  };
  return {
    ctx,
    async close() {
      await Promise.allSettled([db.end(), clock.close()]);
      redis.disconnect();
    },
  };
}
