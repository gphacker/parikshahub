import { z } from 'zod';
import type { EventEnvelope } from './envelope.js';

/**
 * Event registry. Every event type declares a schema per version plus upcasters (vN -> vN+1).
 * Consumers always receive the latest shape this build knows; newer shapes are dead-lettered, not crashed on.
 */
type Upcaster = (payload: any) => unknown;

interface EventDefinition {
  type: string;
  versions: Record<number, z.ZodTypeAny>;
  upcast: Record<number, Upcaster>;
  latest: number;
}

const registry = new Map<string, EventDefinition>();

export function defineEvent(def: { type: string; versions: Record<number, z.ZodTypeAny>; upcast?: Record<number, Upcaster> }): EventDefinition {
  const versionNumbers = Object.keys(def.versions).map(Number);
  const latest = Math.max(...versionNumbers);
  for (let v = 1; v < latest; v++) {
    if (!def.versions[v] || !def.upcast?.[v]) throw new Error(`${def.type}: version ${v} needs a schema and an upcaster`);
  }
  const full: EventDefinition = { type: def.type, versions: def.versions, upcast: def.upcast ?? {}, latest };
  registry.set(def.type, full);
  return full;
}

export function latestVersion(type: string): number {
  const def = registry.get(type);
  if (!def) throw new Error(`unknown event type ${type}`);
  return def.latest;
}

const envelopeSchema = z.object({
  eventId: z.string().uuid(),
  type: z.string().min(1),
  version: z.number().int().positive(),
  occurredAt: z.string(),
  producer: z.string(),
  correlationId: z.string(),
  causationId: z.string().optional(),
  aggregateId: z.string(),
  payload: z.unknown(),
});

export type ParsedEvent =
  | { kind: 'ok'; envelope: EventEnvelope; payload: unknown }
  | { kind: 'unknown-type'; envelope: EventEnvelope }
  | { kind: 'newer-version'; envelope: EventEnvelope }
  | { kind: 'invalid'; error: string };

export function parseEvent(raw: unknown): ParsedEvent {
  const env = envelopeSchema.safeParse(raw);
  if (!env.success) return { kind: 'invalid', error: env.error.message };
  const envelope = env.data as EventEnvelope;
  const def = registry.get(envelope.type);
  if (!def) return { kind: 'unknown-type', envelope };
  if (envelope.version > def.latest) return { kind: 'newer-version', envelope };
  const schema = def.versions[envelope.version];
  if (!schema) return { kind: 'invalid', error: `${envelope.type} has no version ${envelope.version}` };
  const parsed = schema.safeParse(envelope.payload);
  if (!parsed.success) return { kind: 'invalid', error: parsed.error.message };
  let payload: unknown = parsed.data;
  for (let v = envelope.version; v < def.latest; v++) payload = def.upcast[v]!(payload);
  return { kind: 'ok', envelope, payload };
}
