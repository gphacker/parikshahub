import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createApp, guard, signToken, type Clock, type ClockOverride } from '@ph/shared';

const sets: Array<ClockOverride | null> = [];
const clock: Clock = { now: () => new Date(), set: async (o) => void sets.push(o), close: async () => {} };
const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379');
const app = createApp({
  service: 'test',
  clock,
  redis,
  routes: (a) => {
    a.get('/boom', guard.public, () => {
      throw new Error('secret internals');
    });
    a.get('/ctx', guard.public, (_req, res) => void res.json({ ok: true }));
  },
});

afterEach(() => {
  delete process.env.FAULTS_ENABLED;
});
afterAll(() => redis.disconnect());

describe('createApp', () => {
  it('echoes the incoming correlation id', async () => {
    const res = await request(app).get('/ctx').set('X-Correlation-Id', 'corr-123').expect(200);
    expect(res.headers['x-correlation-id']).toBe('corr-123');
  });

  it('creates a correlation id when none is sent', async () => {
    const res = await request(app).get('/ctx').expect(200);
    expect(res.headers['x-correlation-id']).toHaveLength(36);
  });

  it('requires a token for the clock admin route', async () => {
    process.env.FAULTS_ENABLED = 'true';
    await request(app).put('/admin/clock').send({ mode: 'offset', offsetMs: 1 }).expect(401);
  });

  it('hides admin routes when faults are disabled', async () => {
    const token = await signToken({ sub: 'ops', role: 'ops' });
    await request(app).put('/admin/clock').set('Authorization', `Bearer ${token}`).send({ mode: 'offset', offsetMs: 1 }).expect(404);
  });

  it('sets the clock for ops when faults are enabled', async () => {
    process.env.FAULTS_ENABLED = 'true';
    const token = await signToken({ sub: 'ops', role: 'ops' });
    await request(app).put('/admin/clock').set('Authorization', `Bearer ${token}`).send({ mode: 'offset', offsetMs: 5000 }).expect(204);
    expect(sets.at(-1)).toEqual({ mode: 'offset', offsetMs: 5000 });
  });

  it('rejects a malformed clock override', async () => {
    process.env.FAULTS_ENABLED = 'true';
    const token = await signToken({ sub: 'ops', role: 'ops' });
    await request(app).put('/admin/clock').set('Authorization', `Bearer ${token}`).send({ mode: 'sideways' }).expect(400);
  });

  it('hides internals on an unexpected error', async () => {
    const res = await request(app).get('/boom').set('X-Correlation-Id', 'corr-err').expect(500);
    expect(res.body).toEqual({ error: 'internal', correlationId: 'corr-err' });
    expect(JSON.stringify(res.body)).not.toContain('secret internals');
  });
});
