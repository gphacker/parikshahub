import { sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { createClock, type Clock } from './clock.js';
import { createDb, type Db } from './db.js';

export interface Infra {
  db: Db;
  pool: pg.Pool;
  redis: Redis;
  clock: Clock;
  close(): Promise<void>;
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing required environment variable ${name}`);
  return value;
}

/** Connects to Postgres/Redis, runs this service's migrations (serialised across replicas) and builds the clock. */
export async function connectInfra(opts: { migrationsFolder: string; schema: string }): Promise<Infra> {
  const { db, pool } = createDb(requireEnv('DATABASE_URL'));
  await runMigrations(db, opts.migrationsFolder, opts.schema);
  const redisUrl = process.env.REDIS_URL ?? 'redis://redis:6379';
  const redis = new Redis(redisUrl);
  const clock = await createClock(new Redis(redisUrl));
  return {
    db,
    pool,
    redis,
    clock,
    async close() {
      await clock.close();
      redis.disconnect();
      await pool.end();
    },
  };
}

/**
 * Applies drizzle-kit generated migrations inside the service's own schema. Schemas are provisioned by
 * docker/postgres/init.sql (service roles may not create schemas), so CREATE SCHEMA statements are skipped.
 * Replicas starting together serialise on an advisory lock.
 */
export async function runMigrations(db: Db, migrationsFolder: string, schema: string): Promise<void> {
  const migrations = readMigrationFiles({ migrationsFolder });
  const table = sql.raw(`"${schema}"."__migrations"`);
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'migrate:' + schema}))`);
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS ${table} (hash text PRIMARY KEY, created_at bigint NOT NULL)`);
    const applied = await tx.execute<{ hash: string }>(sql`SELECT hash FROM ${table}`);
    const done = new Set(applied.rows.map((r) => r.hash));
    for (const m of migrations) {
      if (done.has(m.hash)) continue;
      for (const statement of m.sql) {
        if (!statement.trim() || /^\s*CREATE SCHEMA/i.test(statement)) continue;
        await tx.execute(sql.raw(statement));
      }
      await tx.execute(sql`INSERT INTO ${table} (hash, created_at) VALUES (${m.hash}, ${m.folderMillis})`);
    }
  });
}
