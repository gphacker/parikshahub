import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { start, type Started } from '../src/app.js';

let svc: Started;
const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const valid = {
  name: 'Asha Rao',
  dob: '2001-04-15',
  districtPrefs: ['D01', 'D02', 'D03'],
  needsGroundFloor: false,
  needsScribe: false,
  waiverEligible: false,
};

async function registeredEventsSince(startId: string) {
  const entries = await redis.xrange('events:registration', startId, '+');
  return entries.map(([, f]) => JSON.parse(f[1]!));
}

beforeAll(async () => {
  svc = await start({ listen: false });
});
beforeEach(async () => {
  await svc.db.execute('TRUNCATE registration.applicant, registration.outbox' as never);
});
afterAll(async () => {
  await svc.stop();
  redis.disconnect();
});

describe('registration', () => {
  it('registers an applicant and announces it once', async () => {
    const startId = `${Date.now()}-0`;
    const res = await request(svc.app).post('/applicants').send(valid).expect(201);
    expect(res.body.applicantId).toMatch(/^A\d{7}$/);
    await sleep(500);
    const events = (await registeredEventsSince(startId)).filter((e) => e.aggregateId === res.body.applicantId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'applicant.registered',
      version: 1,
      payload: {
        applicantId: res.body.applicantId,
        name: 'Asha Rao',
        dob: '2001-04-15',
        districtPrefs: ['D01', 'D02', 'D03'],
        needsGroundFloor: false,
        needsScribe: false,
        waiverEligible: false,
        photo: { version: 1 },
      },
    });
  });

  it('rejects repeated district preferences', async () => {
    await request(svc.app).post('/applicants').send({ ...valid, districtPrefs: ['D01', 'D01', 'D02'] }).expect(400);
  });

  it('rejects a scribe need without a ground-floor need', async () => {
    await request(svc.app).post('/applicants').send({ ...valid, needsScribe: true, needsGroundFloor: false }).expect(400);
  });

  it('rejects an unknown district', async () => {
    await request(svc.app).post('/applicants').send({ ...valid, districtPrefs: ['D01', 'D02', 'D99'] }).expect(400);
  });

  it('bulk-registers 5,000 applicants for ops and announces each', async () => {
    const login = await request(svc.app).post('/auth/login').send({ username: 'ops', password: 'ops-demo' }).expect(200);
    const applicants = Array.from({ length: 5000 }, (_, i) => ({
      ...valid,
      name: `Cand-${i}`,
      appliedAt: new Date(Date.UTC(2026, 8, 1) + i * 1000).toISOString(),
    }));
    const startId = `${Date.now()}-0`;
    const res = await request(svc.app).post('/admin/applicants/bulk').set('Authorization', `Bearer ${login.body.token}`).send({ applicants }).expect(201);
    expect(res.body.applicantIds).toHaveLength(5000);
    const deadline = Date.now() + 15_000;
    let count = 0;
    while (Date.now() < deadline) {
      count = (await registeredEventsSince(startId)).filter((e) => e.type === 'applicant.registered').length;
      if (count >= 5000) break;
      await sleep(200);
    }
    expect(count).toBe(5000);
  });

  it('refuses bulk registration without the ops role', async () => {
    await request(svc.app).post('/admin/applicants/bulk').send({ applicants: [] }).expect(401);
  });

  it('logs a candidate in with their date of birth', async () => {
    const reg = await request(svc.app).post('/applicants').send(valid).expect(201);
    const res = await request(svc.app).post('/auth/login').send({ username: reg.body.applicantId, password: '2001-04-15' }).expect(200);
    expect(res.body).toMatchObject({ role: 'candidate', subject: reg.body.applicantId });
  });

  it('rejects a wrong password', async () => {
    const reg = await request(svc.app).post('/applicants').send(valid).expect(201);
    await request(svc.app).post('/auth/login').send({ username: reg.body.applicantId, password: '1999-01-01' }).expect(401);
    await request(svc.app).post('/auth/login').send({ username: 'ops', password: 'wrong' }).expect(401);
  });
});
