import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createClock, type Clock } from '@ph/shared';

const url = process.env.REDIS_URL ?? 'redis://redis:6379';
let redis: Redis;
let a: Clock;
let b: Clock;

beforeAll(async () => {
  redis = new Redis(url);
  a = await createClock(redis);
  b = await createClock(new Redis(url));
});
afterEach(async () => a.set(null));
afterAll(async () => {
  await a.close();
  await b.close();
  redis.disconnect();
});

const settle = () => new Promise((r) => setTimeout(r, 200));

describe('clock', () => {
  it('follows real time with no override', () => {
    expect(Math.abs(a.now().getTime() - Date.now())).toBeLessThan(50);
  });

  it('applies an offset to every clock instance', async () => {
    await a.set({ mode: 'offset', offsetMs: 3_600_000 });
    await settle();
    expect(b.now().getTime()).toBeGreaterThanOrEqual(Date.now() + 3_599_000);
  });

  it('can be frozen at an exact instant', async () => {
    await a.set({ mode: 'frozen', at: '2026-12-07T10:00:00.000Z' });
    await settle();
    expect(b.now().toISOString()).toBe('2026-12-07T10:00:00.000Z');
  });

  it('returns to real time when the override is cleared', async () => {
    await a.set({ mode: 'offset', offsetMs: 10_000_000 });
    await a.set(null);
    await settle();
    expect(Math.abs(b.now().getTime() - Date.now())).toBeLessThan(50);
  });
});
