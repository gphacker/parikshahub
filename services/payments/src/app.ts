import { fileURLToPath } from 'node:url';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import { connectInfra, createApp, logger, startConsumer, startRelay, STREAMS, type Db } from '@ph/shared';
import { inbox, outbox } from './db/schema.js';
import type { Deps } from './deps.js';
import { gatewayClient } from './gatewayClient.js';
import { handlers } from './handlers.js';
import { startReconciler } from './reconciler.js';
import { registerRoutes } from './routes.js';

export interface Started {
  app: Express;
  db: Db;
  deps: Deps;
  stop(): Promise<void>;
}

export async function start({
  listen = true,
  port = Number(process.env.PORT ?? 3000),
  gatewayUrl = process.env.GATEWAY_URL ?? 'http://gateway-sim:3000',
  callbackBase = process.env.PAYMENTS_CALLBACK_BASE,
  reconcileIntervalMs = 5000,
} = {}): Promise<Started> {
  const infra = await connectInfra({ migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)), schema: 'payments' });
  let server: Server | undefined;
  let callbackUrl = `${callbackBase ?? 'http://payments:3000'}/gateway/callback`;
  const deps: Deps = { db: infra.db, clock: infra.clock, gateway: gatewayClient(gatewayUrl, '') };
  const app = createApp({ service: 'payments', clock: infra.clock, redis: infra.redis, routes: (a) => registerRoutes(a, deps) });
  if (listen) {
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(port, () => resolve(s));
    });
    if (!callbackBase && port === 0) callbackUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/gateway/callback`;
    logger.info({ port: (server.address() as AddressInfo).port }, 'payments listening');
  }
  deps.gateway = gatewayClient(gatewayUrl, callbackUrl);
  const relay = startRelay({ db: infra.db, outbox, redis: infra.redis });
  const consumer = startConsumer({
    db: infra.db,
    inbox,
    redis: infra.redis,
    group: 'payments',
    consumerName: `payments-${process.pid}-${Math.random().toString(36).slice(2, 6)}`,
    streams: [STREAMS.registration],
    handlers: handlers(infra.clock),
  });
  const reconciler = startReconciler(deps, reconcileIntervalMs);
  return {
    app,
    db: infra.db,
    deps,
    async stop() {
      reconciler.stop();
      server?.close();
      await consumer.stop();
      await relay.stop();
      await infra.close();
    },
  };
}
