import { v7 as uuidv7 } from 'uuid';
import type { Clock } from './clock.js';
import { currentContext } from './context.js';

export interface EventEnvelope<P = unknown> {
  eventId: string;
  type: string;
  version: number;
  occurredAt: string;
  producer: string;
  correlationId: string;
  causationId?: string;
  aggregateId: string;
  payload: P;
}

export function newId(): string {
  return uuidv7();
}

export function makeEnvelope<P>(type: string, version: number, aggregateId: string, payload: P, clock: Clock): EventEnvelope<P> {
  const ctx = currentContext();
  return {
    eventId: uuidv7(),
    type,
    version,
    occurredAt: clock.now().toISOString(),
    producer: process.env.SERVICE_NAME ?? 'unknown',
    correlationId: ctx?.correlationId ?? uuidv7(),
    ...(ctx?.causationId ? { causationId: ctx.causationId } : {}),
    aggregateId,
    payload,
  };
}
