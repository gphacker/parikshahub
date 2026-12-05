import { AsyncLocalStorage } from 'node:async_hooks';

/** Correlation context carried across HTTP requests, events and jobs so one ID traces a whole flow. */
export interface TraceContext {
  correlationId: string;
  causationId?: string;
}

const storage = new AsyncLocalStorage<TraceContext>();

export function runWithContext<T>(ctx: TraceContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

export function currentContext(): TraceContext | undefined {
  return storage.getStore();
}
