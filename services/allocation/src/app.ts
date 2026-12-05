import { fileURLToPath } from 'node:url';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import type { Queue } from 'bullmq';
import { connectInfra, createApp, createQueue, logger, QUEUES, redisConnection, startConsumer, startRelay, STREAMS, type Db } from '@ph/shared';
import { inbox, outbox } from './db/schema.js';
import { ensureDemoCentres } from './demoCentres.js';
import { handlers } from './handlers.js';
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
  /** Run the HTTP API, event consumer and outbox relay. */
  api?: boolean;
  /** Run the allocation worker in this process (tests, or the allocation-worker container). */
  worker?: false | { seatBatchSize?: number; exit?: (code: number) => unknown };
}

export async function start({ listen = true, port = Number(process.env.PORT ?? 3000), api = true, worker = false }: StartOptions = {}): Promise<Started> {
  const infra = await connectInfra({ migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)), schema: 'allocation' });
  await ensureDemoCentres(infra.db);
  const queueConnection = redisConnection();
  const queue = createQueue(QUEUES.allocation, queueConnection);
  const stops: Array<() => Promise<void>> = [];
  const app = createApp({ service: 'allocation', clock: infra.clock, redis: infra.redis, routes: (a) => registerRoutes(a, { db: infra.db, clock: infra.clock, queue }) });

  if (api) {
    const relay = startRelay({ db: infra.db, outbox, redis: infra.redis });
    const consumer = startConsumer({
      db: infra.db,
      inbox,
      redis: infra.redis,
      group: 'allocation',
      consumerName: `allocation-${process.pid}-${Math.random().toString(36).slice(2, 6)}`,
      streams: [STREAMS.registration, STREAMS.payments],
      handlers: handlers(),
    });
    stops.push(() => consumer.stop(), () => relay.stop());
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
    logger.info({ port: (server.address() as AddressInfo).port, api, worker: Boolean(worker) }, 'allocation listening');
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
