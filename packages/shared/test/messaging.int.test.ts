import { Redis } from 'ioredis';
import pg from 'pg';
import { pgSchema, text } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createDb,
  defineEvent,
  enqueueEvent,
  makeEnvelope,
  outboxTables,
  relayOnce,
  startConsumer,
  type Clock,
} from '@ph/shared';

const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL!;
const REDIS_URL = process.env.REDIS_URL ?? 'redis://redis:6379';
const schema = pgSchema('msgtest');
const { outbox, inbox } = outboxTables(schema);
const thing = schema.table('thing', { id: text('id').primaryKey() });

defineEvent({ type: 'test.ping', versions: { 1: z.object({ n: z.number() }) } });

const clock: Clock = { now: () => new Date(), set: async () => {}, close: async () => {} };
let admin: pg.Pool;
let redis: Redis;
let db: ReturnType<typeof createDb>['db'];
let pool: pg.Pool;
let stream: string;

const ping = (n: number) => makeEnvelope('test.ping', 1, `agg-${n}`, { n }, clock);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => Promise<boolean> | boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(50);
  }
  throw new Error('condition not reached');
}

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: ADMIN_URL });
  await admin.query(`
    DROP SCHEMA IF EXISTS msgtest CASCADE;
    CREATE SCHEMA msgtest;
    CREATE TABLE msgtest.thing (id text PRIMARY KEY);
    CREATE TABLE msgtest.outbox (
      id bigserial PRIMARY KEY, event_id uuid NOT NULL UNIQUE, stream text NOT NULL,
      envelope jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), published_at timestamptz);
    CREATE TABLE msgtest.inbox (
      consumer text NOT NULL, event_id uuid NOT NULL, processed_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (consumer, event_id));`);
  ({ db, pool } = createDb(ADMIN_URL));
  redis = new Redis(REDIS_URL);
});

beforeEach(async () => {
  await admin.query('TRUNCATE msgtest.thing, msgtest.outbox, msgtest.inbox');
  stream = `test:events:${Math.random().toString(36).slice(2)}`;
});

afterAll(async () => {
  await admin.query('DROP SCHEMA IF EXISTS msgtest CASCADE');
  await admin.end();
  await pool.end();
  redis.disconnect();
});

describe('outbox', () => {
  it('commits state and event together or not at all', async () => {
    await expect(
      db.transaction(async (tx) => {
        await tx.insert(thing).values({ id: 't1' });
        await enqueueEvent(tx, outbox, stream, ping(1));
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const counts = await admin.query('SELECT (SELECT count(*) FROM msgtest.thing) t, (SELECT count(*) FROM msgtest.outbox) o');
    expect(counts.rows[0]).toEqual({ t: '0', o: '0' });
  });
});

describe('relay', () => {
  it('publishes in id order and marks rows published', async () => {
    for (let i = 0; i < 10; i++) await db.transaction((tx) => enqueueEvent(tx, outbox, stream, ping(i)));
    await relayOnce({ db, outbox, redis, batchSize: 500 });
    const entries = await redis.xrange(stream, '-', '+');
    expect(entries.map(([, f]) => JSON.parse(f[1]!).payload.n)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const pending = await admin.query('SELECT count(*) FROM msgtest.outbox WHERE published_at IS NULL');
    expect(pending.rows[0].count).toBe('0');
  });
});

describe('consumer', () => {
  const consume = (group: string, handled: number[], opts: Partial<Parameters<typeof startConsumer>[0]> = {}) =>
    startConsumer({
      db,
      inbox,
      redis,
      group,
      consumerName: `${group}-c1`,
      streams: [stream],
      fromStart: true,
      claimIdleMs: 200,
      handlers: { 'test.ping': async (p: { n: number }) => void handled.push(p.n) },
      ...opts,
    });

  it('handles a duplicate publish once', async () => {
    const env = ping(1);
    await db.transaction((tx) => enqueueEvent(tx, outbox, stream, env));
    await redis.xadd(stream, '*', 'env', JSON.stringify(env)); // relay crashed after XADD, before marking
    await relayOnce({ db, outbox, redis, batchSize: 500 });
    expect(await redis.xlen(stream)).toBe(2);
    const handled: number[] = [];
    const c = consume('g-dup', handled);
    await until(async () => (await admin.query('SELECT count(*) FROM msgtest.inbox')).rows[0].count === '1');
    await sleep(300);
    await c.stop();
    expect(handled).toEqual([1]);
  });

  it('is idempotent under redelivery of the same envelope', async () => {
    const env = ping(7);
    for (let i = 0; i < 3; i++) await redis.xadd(stream, '*', 'env', JSON.stringify(env));
    const handled: number[] = [];
    const c = consume('g-redeliver', handled);
    await until(async () => (await redis.xpending(stream, 'g-redeliver'))[0] === 0 && handled.length > 0);
    await c.stop();
    expect(handled).toEqual([7]);
    expect((await admin.query('SELECT count(*) FROM msgtest.inbox')).rows[0].count).toBe('1');
  });

  it('dead-letters a poison message after 5 deliveries without blocking the next one', async () => {
    const bad = ping(666);
    const good = ping(2);
    await redis.xadd(stream, '*', 'env', JSON.stringify(bad));
    await redis.xadd(stream, '*', 'env', JSON.stringify(good));
    const handled: number[] = [];
    const c = consume('g-poison', handled, {
      handlers: {
        'test.ping': async (p: { n: number }) => {
          if (p.n === 666) throw new Error('poison');
          handled.push(p.n);
        },
      },
    });
    await until(() => handled.includes(2));
    await until(async () => {
      const dlq = await redis.xrange('events:dlq', '-', '+');
      return dlq.some(([, f]) => f.includes('g-poison') && f.some((v) => v.includes(bad.eventId)));
    }, 20_000);
    await until(async () => (await redis.xpending(stream, 'g-poison'))[0] === 0);
    await c.stop();
    expect(handled).toEqual([2]);
  });

  it('sends a newer event version straight to the DLQ', async () => {
    const future = { ...ping(3), version: 9 };
    await redis.xadd(stream, '*', 'env', JSON.stringify(future));
    const handled: number[] = [];
    const c = consume('g-newer', handled);
    await until(async () => {
      const dlq = await redis.xrange('events:dlq', '-', '+');
      return dlq.some(([, f]) => f.includes('g-newer') && f.some((v) => v.includes(future.eventId)));
    });
    await c.stop();
    expect(handled).toEqual([]);
  });

  it('splits work between two consumers in a group, each event handled once', async () => {
    const pipe = redis.pipeline();
    for (let i = 0; i < 1000; i++) pipe.xadd(stream, '*', 'env', JSON.stringify(ping(i)));
    await pipe.exec();
    const handled: number[] = [];
    const c1 = consume('g-split', handled, { consumerName: 'split-1' });
    const c2 = consume('g-split', handled, { consumerName: 'split-2' });
    await until(() => handled.length >= 1000, 20_000);
    await sleep(300);
    await Promise.all([c1.stop(), c2.stop()]);
    expect(handled).toHaveLength(1000);
    expect(new Set(handled).size).toBe(1000);
  });
});
