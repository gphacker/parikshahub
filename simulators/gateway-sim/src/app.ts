import { createHmac, randomUUID } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { logger, readSecret } from '@ph/shared';

/**
 * Payment gateway simulator. State lives in Redis (gw:*) so a restart keeps orders.
 * Fault switches reproduce what Finance described: slow creation, duplicate and late callbacks,
 * and status queries that disagree with callbacks.
 */
const faultsSchema = z.object({
  timeoutOnCreate: z.boolean().optional(),
  createDelayMs: z.number().int().nonnegative().optional(),
  duplicateCallback: z.number().int().nonnegative().optional(),
  holdOneCallback: z.boolean().optional(),
  statusDisagreesFor: z.number().int().nonnegative().optional(),
  captureDelayMs: z.number().int().nonnegative().optional(),
});
type Faults = z.infer<typeof faultsSchema>;

const K = {
  faults: 'gw:faults',
  order: (id: string) => `gw:order:${id}`,
  orders: 'gw:orders',
  due: 'gw:due',
  held: 'gw:held',
  disagree: 'gw:disagree',
};

export interface GatewaySim {
  app: Express;
  stop(): Promise<void>;
}

export async function createGatewaySim({ redis }: { redis: Redis }): Promise<GatewaySim> {
  const gatewayKey = readSecret('gateway');
  const adminKey = readSecret('sim-admin');
  const faults = async (): Promise<Faults> => JSON.parse((await redis.get(K.faults)) ?? '{}');
  const sign = (body: string) => createHmac('sha256', gatewayKey).update(body).digest('hex');

  async function deliver(url: string, body: string) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-gateway-signature': sign(body) },
          body,
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) return;
      } catch (err) {
        logger.warn({ err, url, attempt }, 'callback delivery failed');
      }
      await new Promise((r) => setTimeout(r, 200 * attempt));
    }
  }

  /** Captures due orders. Runs on a timer so captures survive restarts. */
  async function captureDue() {
    const due = await redis.zrangebyscore(K.due, 0, Date.now(), 'LIMIT', 0, 100);
    for (const orderId of due) {
      if ((await redis.zrem(K.due, orderId)) === 0) continue; // another instance took it
      const captured = await redis.hsetnx(K.order(orderId), 'capturedAt', new Date().toISOString());
      if (!captured) continue;
      await redis.hset(K.order(orderId), 'status', 'SUCCESS', 'captureCount', '1');
      const order = await redis.hgetall(K.order(orderId));
      const body = JSON.stringify({ orderId, gatewayTxnId: order.gatewayTxnId, status: 'SUCCESS', amountPaise: Number(order.amountPaise) });
      const f = await faults();
      if (f.holdOneCallback) await redis.rpush(K.held, JSON.stringify({ url: order.callbackUrl, body }));
      // Deliver in the background: a slow or dead merchant endpoint must not delay other captures.
      void (async () => {
        for (let i = 0; i < 1 + (f.duplicateCallback ?? 0); i++) await deliver(order.callbackUrl!, body);
      })();
    }
  }
  let ticking = false;
  const timer = setInterval(() => {
    if (ticking) return;
    ticking = true;
    captureDue()
      .catch((err) => logger.error({ err }, 'capture loop failed'))
      .finally(() => (ticking = false));
  }, 25);

  const requireAdmin = (req: Request, res: Response, next: NextFunction) =>
    req.header('x-sim-admin') === adminKey ? next() : void res.status(401).json({ error: 'unauthenticated' });

  const app = express();
  app.use(express.json());
  app.get('/health', (_req, res) => void res.json({ status: 'ok' }));

  app.post('/orders', async (req, res) => {
    const { orderId, amountPaise, callbackUrl } = z
      .object({ orderId: z.string().min(1).max(64), amountPaise: z.number().int().positive(), callbackUrl: z.string().url() })
      .parse(req.body);
    const f = await faults();
    const created = await redis.hsetnx(K.order(orderId), 'orderId', orderId);
    if (created) {
      await redis.hset(K.order(orderId), 'gatewayTxnId', `txn_${randomUUID()}`, 'amountPaise', String(amountPaise), 'callbackUrl', callbackUrl, 'status', 'PENDING', 'captureCount', '0');
      await redis.rpush(K.orders, orderId);
      await redis.zadd(K.due, Date.now() + (f.captureDelayMs ?? 200), orderId);
    }
    const order = await redis.hgetall(K.order(orderId));
    if (f.timeoutOnCreate) await new Promise((r) => setTimeout(r, f.createDelayMs ?? 10_000));
    res.status(201).json({ orderId, gatewayTxnId: order.gatewayTxnId });
  });

  app.get('/orders/:orderId', async (req, res) => {
    const order = await redis.hgetall(K.order(req.params.orderId));
    if (!order.orderId) return void res.json({ orderId: req.params.orderId, status: 'NOT_FOUND' });
    if (order.status === 'SUCCESS' && (await redis.decr(K.disagree)) >= 0) {
      return void res.json({ orderId: order.orderId, status: 'PENDING' });
    }
    res.json({ orderId: order.orderId, status: order.status, gatewayTxnId: order.gatewayTxnId });
  });

  app.put('/admin/faults', requireAdmin, async (req, res) => {
    const next = faultsSchema.parse(req.body ?? {});
    await redis.set(K.faults, JSON.stringify({ ...(await faults()), ...next }));
    if (next.statusDisagreesFor !== undefined) await redis.set(K.disagree, String(next.statusDisagreesFor));
    res.sendStatus(204);
  });
  app.delete('/admin/faults', requireAdmin, async (_req, res) => {
    await redis.del(K.faults, K.disagree);
    res.sendStatus(204);
  });
  app.get('/admin/orders', requireAdmin, async (_req, res) => {
    const ids = await redis.lrange(K.orders, 0, -1);
    const orders = await Promise.all(ids.map((id) => redis.hgetall(K.order(id))));
    res.json(orders.map((o) => ({ orderId: o.orderId, status: o.status, gatewayTxnId: o.gatewayTxnId, captureCount: Number(o.captureCount ?? 0) })));
  });
  app.post('/admin/deliver-held', requireAdmin, async (_req, res) => {
    let delivered = 0;
    for (let raw = await redis.lpop(K.held); raw; raw = await redis.lpop(K.held)) {
      const { url, body } = JSON.parse(raw) as { url: string; body: string };
      await deliver(url, body);
      delivered++;
    }
    res.json({ delivered });
  });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(err instanceof z.ZodError ? 400 : 500).json({ error: err instanceof z.ZodError ? 'invalid_request' : 'internal' });
  });

  return {
    app,
    async stop() {
      clearInterval(timer);
    },
  };
}
