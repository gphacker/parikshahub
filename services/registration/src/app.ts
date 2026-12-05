import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import type { Server } from 'node:http';
import { connectInfra, createApp, logger, putObject, startRelay, type Db } from '@ph/shared';
import { account, outbox } from './db/schema.js';
import { hashPassword } from './passwords.js';
import { PHOTO_BUCKET, placeholderPhoto, SHARED_PLACEHOLDER_KEY } from './photos.js';
import { registerRoutes } from './routes.js';

export interface Started {
  app: Express;
  db: Db;
  stop(): Promise<void>;
}

/** Demo staff logins (documented in the README). Override passwords through the environment in a real deployment. */
const STAFF = [
  { username: 'ops', role: 'ops', subject: 'ops', password: process.env.DEMO_OPS_PASSWORD ?? 'ops-demo' },
  { username: 'admin', role: 'board-admin', subject: 'admin', password: process.env.DEMO_ADMIN_PASSWORD ?? 'admin-demo' },
  { username: 'hub01', role: 'hub', subject: 'HUB01', password: process.env.DEMO_HUB_PASSWORD ?? 'hub-demo' },
  { username: 'hub02', role: 'hub', subject: 'HUB02', password: process.env.DEMO_HUB_PASSWORD ?? 'hub-demo' },
  { username: 'dept01', role: 'department', subject: 'DEPT01', password: process.env.DEMO_DEPT_PASSWORD ?? 'dept-demo' },
];

async function ensureStaff(db: Db) {
  for (const s of STAFF) {
    await db.insert(account).values({ username: s.username, role: s.role, subject: s.subject, passwordHash: await hashPassword(s.password) }).onConflictDoNothing();
  }
}

export async function start({ listen = true, port = Number(process.env.PORT ?? 3000) } = {}): Promise<Started> {
  const infra = await connectInfra({ migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)), schema: 'registration' });
  await ensureStaff(infra.db);
  await putObject(PHOTO_BUCKET, SHARED_PLACEHOLDER_KEY, placeholderPhoto('shared-placeholder'), 'image/png');
  const app = createApp({ service: 'registration', clock: infra.clock, redis: infra.redis, routes: (a) => registerRoutes(a, infra) });
  const relay = startRelay({ db: infra.db, outbox, redis: infra.redis });
  let server: Server | undefined;
  if (listen) server = app.listen(port, () => logger.info({ port }, 'registration listening'));
  return {
    app,
    db: infra.db,
    async stop() {
      server?.close();
      await relay.stop();
      await infra.close();
    },
  };
}
