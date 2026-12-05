import request from 'supertest';
import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeEnvelope, setFault, signToken, STREAMS, type Clock } from '@ph/shared';
import { start, type Started } from '../src/app.js';
import { demoCentres, ensureDemoCentres } from '../src/demoCentres.js';
import { failRunOnExhausted } from '../src/worker.js';

const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379');
const realClock: Clock = { now: () => new Date(), set: async () => {}, close: async () => {} };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SEAT_BATCH = 500;

let svc: Started;
let crashes = 0;

async function until<T>(fn: () => Promise<T | undefined | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error('condition not reached');
}

const rows = async <T>(q: ReturnType<typeof sql>) => (await svc.db.execute(q)).rows as T[];
const opsToken = () => signToken({ sub: 'ops', role: 'ops' });

async function publish(stream: string, type: string, aggregateId: string, payload: object) {
  await redis.xadd(stream, '*', 'env', JSON.stringify(makeEnvelope(type, 1, aggregateId, payload, realClock)));
}

/** Seeds eligible applicants straight into the projection (the event path is covered separately). */
async function seedEligible(n: number) {
  await svc.db.execute(sql`TRUNCATE allocation.applicant_proj`);
  await svc.db.execute(sql`
    INSERT INTO allocation.applicant_proj (applicant_id, applied_at, prefs, needs_ground_floor, needs_scribe, registered, fee_ok)
    SELECT 'A' || lpad(g::text, 7, '0'), timestamptz '2026-09-01' + g * interval '1 second',
           ARRAY['D' || lpad((g % 30 + 1)::text, 2, '0'), 'D' || lpad(((g + 1) % 30 + 1)::text, 2, '0'), 'D' || lpad(((g + 2) % 30 + 1)::text, 2, '0')],
           g % 40 = 0, g % 400 = 0, true, true
    FROM generate_series(1, ${n}) g`);
}

async function runToEnd(mode: 'FINALISE' | 'VERIFY') {
  const res = await request(svc.app).post('/runs').set('Authorization', `Bearer ${await opsToken()}`).send({ mode }).expect(202);
  const runId: string = res.body.runId;
  const done = await until(async () => {
    const r = await request(svc.app).get(`/runs/${runId}`).set('Authorization', `Bearer ${await opsToken()}`);
    return ['FINALISED', 'VERIFIED', 'FAILED'].includes(r.body.status) ? r.body : undefined;
  }, 60_000);
  return { runId, run: done as { status: string; seatCount: number; outputHash: string; reasons: string[] } };
}

beforeAll(async () => {
  await svc?.stop();
  svc = await start({
    listen: false,
    worker: {
      seatBatchSize: SEAT_BATCH,
      exit: () => {
        crashes++;
        throw new Error('simulated worker crash');
      },
    },
  });
  await svc.queue.obliterate({ force: true });
  await svc.db.execute(sql`TRUNCATE allocation.seat, allocation.run, allocation.active_allocation, allocation.outbox`);
});
afterAll(async () => {
  await setFault(redis, 'allocation-worker', null);
  await svc.stop();
  redis.disconnect();
});

describe('allocation service', () => {
  it('treats an applicant whose fee event arrives before registration as eligible', async () => {
    const id = `A8${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
    await publish(STREAMS.payments, 'fee.paid', id, { applicantId: id, intentId: '00000000-0000-7000-8000-000000000000', amountPaise: 50000, paidAt: new Date().toISOString() });
    await sleep(300);
    await publish(STREAMS.registration, 'applicant.registered', id, {
      applicantId: id,
      name: 'Early Payer',
      dob: '2000-01-01',
      districtPrefs: ['D01', 'D02', 'D03'],
      needsGroundFloor: false,
      needsScribe: false,
      waiverEligible: false,
      appliedAt: new Date().toISOString(),
      photo: { key: 'placeholder/1.png', version: 1 },
    });
    await until(async () => (await rows(sql`SELECT 1 FROM allocation.applicant_proj WHERE applicant_id = ${id} AND registered AND fee_ok`)).length === 1);
  });

  it('finalises 2 000 applicants as one seats_assigned chunk and one finalised event', async () => {
    await seedEligible(2000);
    const { runId, run } = await runToEnd('FINALISE');
    expect(run.status).toBe('FINALISED');
    const events = await rows<{ type: string; payload: { chunkCount?: number; seatCount?: number; seats?: unknown[] } }>(
      sql`SELECT envelope->>'type' AS type, envelope->'payload' AS payload FROM allocation.outbox WHERE envelope->'payload'->>'runId' = ${runId} ORDER BY id`,
    );
    expect(events.map((e) => e.type)).toEqual(['allocation.seats_assigned', 'allocation.finalised']);
    expect(events[0]!.payload.chunkCount).toBe(1);
    expect(events[0]!.payload.seats).toHaveLength(2000);
    expect(events[1]!.payload.seatCount).toBe(2000);
  });

  it('rejects a seat number beyond capacity in the database itself', async () => {
    const [run] = await rows<{ run_id: string }>(sql`SELECT run_id FROM allocation.run LIMIT 1`);
    const err = await svc.db
      .execute(sql`
        INSERT INTO allocation.seat (run_id, applicant_id, centre_id, centre_code, district_id, shift, seat_no, capacity, ground_floor_capacity, scribe_capacity, needs_ground_floor, needs_scribe, via_fallback)
        VALUES (${run!.run_id}, 'AX000001', 'CX', 'CX', 'D01', 1, 11, 10, 2, 1, false, false, false)`)
      .then(() => undefined, (e: Error & { cause?: { constraint?: string } }) => e);
    // drizzle wraps the driver error; the violated constraint is on the cause
    expect(err?.cause?.constraint).toBe('seat_within_capacity');
  });

  it('finishes a run whose worker crashed mid-write with exactly one seat per applicant', async () => {
    await seedEligible(2000);
    // crash point 1 = job start, 2 = after first seat batch, 3 = after the second batch → crash mid-write
    await setFault(redis, 'allocation-worker', 2);
    const { runId, run } = await runToEnd('FINALISE');
    expect(crashes).toBe(1);
    expect(run.status).toBe('FINALISED');
    const [count] = await rows<{ n: string; distinct_applicants: string }>(
      sql`SELECT count(*) AS n, count(DISTINCT applicant_id) AS distinct_applicants FROM allocation.seat WHERE run_id = ${runId}`,
    );
    expect(Number(count!.n)).toBe(2000);
    expect(Number(count!.distinct_applicants)).toBe(2000);
  });

  it('serves the candidate their seat from the active allocation', async () => {
    const res = await request(svc.app)
      .get('/candidates/A0000001/seat')
      .set('Authorization', `Bearer ${await signToken({ sub: 'A0000001', role: 'candidate' })}`)
      .expect(200);
    expect(res.body).toMatchObject({ applicantId: 'A0000001', shift: expect.any(Number), seatNo: expect.any(Number) });
  });

  it('a VERIFY run reproduces the finalised output hash', async () => {
    const active = await rows<{ output_hash: string }>(
      sql`SELECT r.output_hash FROM allocation.active_allocation a JOIN allocation.run r USING (run_id)`,
    );
    const { run } = await runToEnd('VERIFY');
    expect(run.status).toBe('VERIFIED');
    expect(run.outputHash).toBe(active[0]!.output_hash);
  });

  it('lists recent runs newest first for the ops page', async () => {
    const res = await request(svc.app).get('/runs').set('Authorization', `Bearer ${await opsToken()}`).expect(200);
    expect(res.body.runs.length).toBeGreaterThanOrEqual(2);
    expect(res.body.runs[0]).toMatchObject({ runId: expect.any(String), mode: 'VERIFY', status: 'VERIFIED' });
    const times = res.body.runs.map((r: { createdAt: string }) => r.createdAt);
    expect([...times].sort().reverse()).toEqual(times);
  });
});

describe('demo centres', () => {
  it('loads once when the API and the worker start together on an empty database', async () => {
    await svc.db.execute(sql`TRUNCATE allocation.centre_shift, allocation.district_nearest`);

    await Promise.all([ensureDemoCentres(svc.db), ensureDemoCentres(svc.db), ensureDemoCentres(svc.db)]);

    const [row] = await rows<{ n: string }>(sql`SELECT count(*) AS n FROM allocation.centre_shift`);
    expect(Number(row!.n)).toBe(demoCentres().length);
  });
});

describe('retry exhaustion', () => {
  it('marks a running allocation run FAILED with a reason when its job runs out of retries', async () => {
    const runId = '00000000-0000-4000-8000-0000000000a1';
    await svc.db.execute(sql`INSERT INTO allocation.run (run_id, mode, status, created_at) VALUES (${runId}, 'FINALISE', 'RUNNING', now())`);
    await failRunOnExhausted(svc.db, { data: { runId } }, new Error('postgres unavailable'));
    const [r] = await rows<{ status: string; reasons: string[] }>(sql`SELECT status, reasons FROM allocation.run WHERE run_id = ${runId}`);
    expect(r).toEqual({ status: 'FAILED', reasons: ['job_failed_after_retries: postgres unavailable'] });
  });
});
