import { describe, expect, it } from 'vitest';

describe('@ph/shared', () => {
  it('exposes its version', async () => {
    const shared = await import('@ph/shared');
    expect(shared.VERSION).toBe('0.1.0');
  });
});
