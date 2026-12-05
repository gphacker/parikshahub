import { Redis } from 'ioredis';
import { logger } from '@ph/shared';
import { createGatewaySim } from './app.js';

const port = Number(process.env.PORT ?? 3000);
const sim = await createGatewaySim({ redis: new Redis(process.env.REDIS_URL ?? 'redis://redis:6379') });
sim.app.listen(port, () => logger.info({ port }, 'gateway simulator listening'));
