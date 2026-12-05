import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineEvent, parseEvent } from '@ph/shared';

defineEvent({
  type: 'demo.thing',
  versions: { 1: z.object({ a: z.string() }), 2: z.object({ a: z.string(), b: z.number() }) },
  upcast: { 1: (p: { a: string }) => ({ ...p, b: 0 }) },
});

const envelope = (version: number, payload: unknown, type = 'demo.thing') => ({
  eventId: '0190f0b0-0000-7000-8000-000000000000',
  type,
  version,
  occurredAt: '2026-12-05T08:00:00.000Z',
  producer: 'test',
  correlationId: 'c',
  aggregateId: 'x',
  payload,
});

describe('parseEvent', () => {
  it('upcasts an older version to the latest shape', () => {
    const r = parseEvent(envelope(1, { a: 'hi' }));
    expect(r.kind).toBe('ok');
    if (r.kind === 'ok') expect(r.payload).toEqual({ a: 'hi', b: 0 });
  });

  it('reports a version newer than this build knows', () => {
    expect(parseEvent(envelope(3, { a: 'hi' })).kind).toBe('newer-version');
  });

  it('reports an unknown type', () => {
    expect(parseEvent(envelope(1, {}, 'nobody.knows')).kind).toBe('unknown-type');
  });

  it('reports an invalid payload', () => {
    expect(parseEvent(envelope(2, { a: 'hi' })).kind).toBe('invalid');
  });

  it('reports a malformed envelope as invalid', () => {
    expect(parseEvent({ nope: true }).kind).toBe('invalid');
  });
});
