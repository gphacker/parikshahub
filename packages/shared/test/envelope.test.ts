import { describe, expect, it } from 'vitest';
import { makeEnvelope, runWithContext, type Clock } from '@ph/shared';

const fixedClock: Clock = {
  now: () => new Date('2026-12-05T08:00:00.000Z'),
  set: async () => {},
  close: async () => {},
};

describe('makeEnvelope', () => {
  it('carries the current correlation id, a v7 event id and the clock time', () => {
    const env = runWithContext({ correlationId: 'c-1' }, () =>
      makeEnvelope('fee.paid', 1, 'A1', { applicantId: 'A1' }, fixedClock),
    );
    expect(env.correlationId).toBe('c-1');
    expect(env.eventId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(env.occurredAt).toBe('2026-12-05T08:00:00.000Z');
    expect(env.aggregateId).toBe('A1');
    expect(env.type).toBe('fee.paid');
    expect(env.version).toBe(1);
  });

  it('records the causing event as causationId', () => {
    const env = runWithContext({ correlationId: 'c-2', causationId: 'e-9' }, () =>
      makeEnvelope('fee.paid', 1, 'A1', {}, fixedClock),
    );
    expect(env.causationId).toBe('e-9');
  });

  it('creates a correlation id when none is in context', () => {
    const env = makeEnvelope('fee.paid', 1, 'A1', {}, fixedClock);
    expect(env.correlationId).toHaveLength(36);
  });
});
