import request from 'supertest';
import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeEnvelope, newId, putObject, seatsOutputHash, signToken, STREAMS, type Clock, type PublishedSeat } from '@ph/shared';
import { start, type Started } from '../src/app.js';
import { qrToken } from '../src/qr.js';

const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379');
const realClock: Clock = { now: () => new Date(), set: async () => {}, close: async () => {} };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PHOTO_KEY = 'test/placeholder.png';
const APPLICANTS = ['A7000001', 'A7000002', 'A7000003', 'A7000004', 'A7000005'];

let svc: Started;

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
const ops = async () => `Bearer ${await signToken({ sub: 'ops', role: 'ops' })}`;

async function publish(stream: string, type: string, aggregateId: string, payload: object) {
  await redis.xadd(stream, '*', 'env', JSON.stringify(makeEnvelope(type, 1, aggregateId, payload, realClock)));
}

function seatsFor(ids: string[]): PublishedSeat[] {
  return ids.map((applicantId, i) => ({ applicantId, centreId: 'C001', centreCode: 'D01-01', districtId: 'D01', shift: 1, seatNo: i + 1 }));
}

/** Publishes a finalised allocation the awkward way: finalised first, then chunks, then a re-sent chunk. */
async function publishAllocation(allocationVersion: number, seats: PublishedSeat[], outputHash = seatsOutputHash(seats)) {
  const runId = newId();
  const size = 2;
  const chunkCount = Math.ceil(seats.length / size);
  await publish(STREAMS.allocation, 'allocation.finalised', runId, { runId, allocationVersion, seatCount: seats.length, outputHash });
  const chunk = (chunkIndex: number) => ({ runId, allocationVersion, chunkIndex, chunkCount, seats: seats.slice(chunkIndex * size, (chunkIndex + 1) * size), chunkHash: 'x' });
  for (let i = chunkCount - 1; i >= 0; i--) await publish(STREAMS.allocation, 'allocation.seats_assigned', runId, chunk(i));
  await publish(STREAMS.allocation, 'allocation.seats_assigned', runId, chunk(0));
}

const runStatus = async (v: number) => (await request(svc.app).get(`/runs/${v}`).set('Authorization', await ops())).body as { status?: string; cards?: Record<string, number> };

beforeAll(async () => {
  const png = new PNG({ width: 4, height: 4 });
  png.data.fill(200);
  await putObject('photos', PHOTO_KEY, PNG.sync.write(png), 'image/png');
  // Test Redis (DB 1) streams also hold other suites' events (e.g. allocation's versions 1-3): start from empty ones.
  await redis.del(STREAMS.allocation, STREAMS.registration);
  svc = await start({ listen: false, worker: {}, reconcileIntervalMs: 300 });
  await svc.queue.obliterate({ force: true });
  await svc.db.execute(
    sql`TRUNCATE admitcards.admit_card, admitcards.generation_run, admitcards.seat_chunk, admitcards.seat_proj, admitcards.applicant_proj, admitcards.outbox, admitcards.inbox`,
  );
  for (const applicantId of APPLICANTS) {
    await publish(STREAMS.registration, 'applicant.registered', applicantId, {
      applicantId,
      name: `Candidate ${applicantId}`,
      dob: '2000-01-01',
      districtPrefs: ['D01', 'D02', 'D03'],
      needsGroundFloor: false,
      needsScribe: false,
      waiverEligible: false,
      appliedAt: new Date().toISOString(),
      photo: { key: PHOTO_KEY, version: 1 },
    });
  }
});
afterAll(async () => {
  await svc.stop();
  redis.disconnect();
});

describe('admit card generation', () => {
  it('generates exactly one card per seat when chunks arrive late and duplicated', async () => {
    await publishAllocation(1, seatsFor(APPLICANTS));
    const run = await until(async () => {
      const r = await runStatus(1);
      return r.status === 'COMPLETE' ? r : undefined;
    });
    expect(run.cards).toMatchObject({ GENERATED: APPLICANTS.length });
    const [{ n }] = await rows<{ n: string }>(sql`SELECT count(*) AS n FROM admitcards.admit_card WHERE allocation_version = 1`);
    expect(Number(n)).toBe(APPLICANTS.length);
  });

  it('holds a run whose seats do not match the published hash', async () => {
    await publishAllocation(2, seatsFor(APPLICANTS), 'not-the-real-hash');
    await until(async () => (await rows(sql`SELECT 1 FROM admitcards.seat_chunk WHERE allocation_version = 2`)).length === 3);
    await sleep(1000);
    expect((await runStatus(2)).status).toBe('WAITING_CHUNKS');
    expect(await rows(sql`SELECT 1 FROM admitcards.admit_card WHERE allocation_version = 2`)).toHaveLength(0);
  });

  it('invalidates cards of an older allocation, and /verify reports them invalid', async () => {
    const [old] = await rows<{ card_id: string }>(sql`SELECT card_id FROM admitcards.admit_card WHERE allocation_version = 1 LIMIT 1`);
    await publishAllocation(3, seatsFor([...APPLICANTS].reverse()));
    await until(async () => (await runStatus(3)).status === 'COMPLETE');

    const stale = await request(svc.app).get(`/verify/${qrToken(old!.card_id)}`).expect(200);
    expect(stale.body).toMatchObject({ valid: false, status: 'INVALIDATED' });
    expect(stale.body).not.toHaveProperty('name');

    const [current] = await rows<{ card_id: string }>(sql`SELECT card_id FROM admitcards.admit_card WHERE allocation_version = 3 LIMIT 1`);
    const fresh = await request(svc.app).get(`/verify/${qrToken(current!.card_id)}`).expect(200);
    expect(fresh.body).toMatchObject({ valid: true, status: 'GENERATED', centreCode: 'D01-01', shift: 1 });

    const forged = await request(svc.app).get(`/verify/${current!.card_id}.AAAA`).expect(200);
    expect(forged.body).toMatchObject({ valid: false });
  });

  it('lets a candidate download their current card', async () => {
    const auth = `Bearer ${await signToken({ sub: APPLICANTS[0]!, role: 'candidate' })}`;
    const meta = await request(svc.app).get(`/candidates/${APPLICANTS[0]}/admit-card`).set('Authorization', auth).expect(200);
    expect(meta.body).toMatchObject({ status: 'GENERATED', allocationVersion: 3, downloadUrl: expect.any(String) });
    const pdf = await request(svc.app).get(meta.body.downloadUrl).set('Authorization', auth).buffer(true).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
  });
});
