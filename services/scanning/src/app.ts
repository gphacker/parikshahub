import { fileURLToPath } from 'node:url';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import type { Queue } from 'bullmq';
import { connectInfra, createApp, createQueue, logger, QUEUES, redisConnection, startRelay, type Db } from '@ph/shared';
import { outbox } from './db/schema.js';
import { startReconciler } from './reconciler.js';
import { registerRoutes } from './routes.js';
import { startWorker } from './worker.js';

export interface Started {
  app: Express;
  db: Db;
  queue: Queue;
  stop(): Promise<void>;
}

export interface StartOptions {
  listen?: boolean;
  port?: number;
  /** Run the HTTP API, outbox relay and reconciler. */
  api?: boolean;
  /** Run the sheet-ingest worker in this process (tests, or the ingest-worker container). */
  worker?: false | { concurrency?: number; exit?: (code: number) => unknown };
  reconcileIntervalMs?: number;
}

export async function start({ listen = true, port = Number(process.env.PORT ?? 3000), api = true, worker = false, reconcileIntervalMs = 10_000 }: StartOptions = {}): Promise<Started> {
  const infra = await connectInfra({ migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)), schema: 'scanning' });
  const queueConnection = redisConnection();
  const queue = createQueue(QUEUES.sheetIngest, queueConnection);
  const stops: Array<() => Promise<void>> = [];
  const app = createApp({ service: 'scanning', clock: infra.clock, redis: infra.redis, routes: (a) => registerRoutes(a, { db: infra.db, clock: infra.clock, queue }) });

  if (api) {
    const relay = startRelay({ db: infra.db, outbox, redis: infra.redis });
    const reconciler = startReconciler(infra.db, infra.clock, queue, reconcileIntervalMs);
    stops.push(async () => reconciler.stop(), () => relay.stop());
  }
  if (worker) {
    const w = startWorker({ db: infra.db, clock: infra.clock, redis: infra.redis }, worker);
    stops.push(() => w.stop());
  }
  let server: Server | undefined;
  if (listen) {
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(port, () => resolve(s));
    });
    logger.info({ port: (server.address() as AddressInfo).port, api, worker: Boolean(worker) }, 'scanning listening');
  }
  return {
    app,
    db: infra.db,
    queue,
    async stop() {
      server?.close();
      for (const stop of stops) await stop();
      await queue.close();
      queueConnection.disconnect();
      await infra.close();
    },
  };
}
