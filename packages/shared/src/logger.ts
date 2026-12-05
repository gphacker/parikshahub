import { pino } from 'pino';
import { currentContext } from './context.js';

export const logger = pino({
  base: { service: process.env.SERVICE_NAME ?? 'unknown' },
  level: process.env.LOG_LEVEL ?? 'info',
  mixin() {
    const ctx = currentContext();
    return ctx ? { correlationId: ctx.correlationId, causationId: ctx.causationId } : {};
  },
});
