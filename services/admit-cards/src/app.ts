import { fileURLToPath } from 'node:url';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import type { Queue } from 'bullmq';
import { connectInfra, createApp, createQueue, logger, QUEUES, redisConnection, startConsumer, startRelay, STREAMS, type Db } from '@ph/shared';
import { inbox, outbox } from './db/schema.js';
import { handlers } from './handlers.js';
import { startReconciler } from './reconciler.js';
import { registerRoutes } from './routes.js';
import { enqueuePending } from './runs.js';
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
  /** Run the HTTP API, event consumer, outbox relay and reconciler. */
  api?: boolean;
  /** Run the card worker in this process (tests, or the admitcard-worker container). */
  worker?: false | { concurrency?: number; exit?: (code: number) => unknown };
  reconcileIntervalMs?: number;
}

/** A run's cards are enqueued shortly after the handler that started it commits; the reconciler is the backstop. */
const KICK_DELAY_MS = 250;

export async function start({ listen = true, port = Number(process.env.PORT ?? 3000), api = true, worker = false, reconcileIntervalMs = 10_000 }: StartOptions = {}): Promise<Started> {
  const infra = await connectInfra({ migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)), schema: 'admitcards' });
  const queueConnection = redisConnection();
  const queue = createQueue(QUEUES.admitCards, queueConnection);
  const stops: Array<() => Promise<void>> = [];
  const app = createApp({ service: 'admit-cards', clock: infra.clock, redis: infra.redis, routes: (a) => registerRoutes(a, { db: infra.db }) });

  if (api) {
    const kick = (allocationVersion: number) =>
      void setTimeout(() => {
        enqueuePending(infra.db, queue, allocationVersion).catch((err) => logger.warn({ err, allocationVersion }, 'enqueue after run start failed; reconciler will retry'));
      }, KICK_DELAY_MS);
    const relay = startRelay({ db: infra.db, outbox, redis: infra.redis });
    const consumer = startConsumer({
      db: infra.db,
      inbox,
      redis: infra.redis,
      group: 'admitcards',
      consumerName: `admitcards-${process.pid}-${Math.random().toString(36).slice(2, 6)}`,
      streams: [STREAMS.registration, STREAMS.allocation],
      handlers: handlers(kick),
    });
    const reconciler = startReconciler(infra.db, queue, reconcileIntervalMs);
    stops.push(async () => reconciler.stop(), () => consumer.stop(), () => relay.stop());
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
    logger.info({ port: (server.address() as AddressInfo).port, api, worker: Boolean(worker) }, 'admit-cards listening');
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
