import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Redis } from 'ioredis';
import { pinoHttp } from 'pino-http';
import { z, ZodError } from 'zod';
import { guard } from './auth.js';
import type { Clock } from './clock.js';
import { currentContext, runWithContext } from './context.js';
import { newId } from './envelope.js';
import { setFault } from './faults.js';
import { logger } from './logger.js';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details?: unknown,
  ) {
    super(code);
  }
}

const clockOverride = z
  .discriminatedUnion('mode', [
    z.object({ mode: z.literal('offset'), offsetMs: z.number().finite() }),
    z.object({ mode: z.literal('frozen'), at: z.string().datetime() }),
  ])
  .nullable();

export interface CreateAppOptions {
  service: string;
  clock: Clock;
  redis: Redis;
  routes: (app: Express) => void;
}

export function createApp({ service, clock, redis, routes }: CreateAppOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const incoming = req.header('x-correlation-id');
    const correlationId = incoming && incoming.length <= 128 ? incoming : newId();
    res.setHeader('X-Correlation-Id', correlationId);
    runWithContext({ correlationId }, () => next());
  });
  app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/health' } }));
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as Request).rawBody = Buffer.from(buf);
      },
    }),
  );
  app.use(express.raw({ type: 'image/png', limit: '5mb' }));
  app.use(guard.authenticate);

  app.get('/health', guard.public, (_req, res) => void res.json({ status: 'ok', service }));
  app.put('/admin/clock', guard.faults, async (req, res) => {
    await clock.set(clockOverride.parse(req.body ?? null));
    res.status(204).end();
  });
  app.put('/admin/faults/:worker', guard.faults, async (req, res) => {
    const { crashAfterN } = z.object({ crashAfterN: z.number().int().nonnegative().nullable() }).parse(req.body);
    await setFault(redis, String(req.params.worker), crashAfterN);
    res.status(204).end();
  });

  routes(app);

  app.use((_req, res) => void res.status(404).json({ error: 'not_found' }));
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const correlationId = currentContext()?.correlationId;
    if (err instanceof ZodError) return void res.status(400).json({ error: 'invalid_request', issues: err.issues, correlationId });
    if (err instanceof HttpError) return void res.status(err.status).json({ error: err.code, details: err.details, correlationId });
    const status = (err as { status?: number }).status;
    if (status && status >= 400 && status < 500) return void res.status(status).json({ error: 'bad_request', correlationId });
    logger.error({ err }, 'unhandled request error');
    res.status(500).json({ error: 'internal', correlationId });
  });
  return app;
}
