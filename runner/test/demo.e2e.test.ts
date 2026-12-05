import { describe, expect, it } from 'vitest';
import { DEMO_CANDIDATE, DEMO_DOB } from '../src/demo.js';

const EDGE = process.env.EDGE_URL ?? 'http://edge:80';
const LOGIN_GUESSES = 30;

async function json<T>(path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const res = await fetch(`${EDGE}${path}`, { ...init, headers: { 'content-type': 'application/json', ...init.headers } });
  return { status: res.status, body: (await res.json()) as T };
}

describe('demo deployment through the edge', () => {
  it('serves the web UI', async () => {
    const res = await fetch(`${EDGE}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('ParikshaHub');
  });

  it('lets the demo candidate log in and see a generated admit card and marks history', async () => {
    const login = await json<{ token: string }>('/api/registration/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: DEMO_CANDIDATE, password: DEMO_DOB }),
    });
    expect(login.status).toBe(200);
    const auth = { authorization: `Bearer ${login.body.token}` };

    const card = await json<{ status: string }>(`/api/admit-cards/candidates/${DEMO_CANDIDATE}/admit-card`, { headers: auth });
    expect(card).toMatchObject({ status: 200, body: { status: 'GENERATED' } });

    // Scenario 10 may publish later key-sets on the same stack; the demo's own provisional and revised keys come first.
    const history = await json<{ versions: Array<{ kind: string; rawQuarters: number | null }> }>(`/api/scoring/candidates/${DEMO_CANDIDATE}/marks/history`, { headers: auth });
    expect(history.status).toBe(200);
    expect(history.body.versions.slice(0, 2)).toMatchObject([
      { kind: 'PROVISIONAL', rawQuarters: expect.any(Number) },
      { kind: 'REVISED', rawQuarters: expect.any(Number) },
    ]);
  });

  // Last in this file: it fills this address's sign-in allowance for about a minute.
  it('throttles repeated sign-in attempts from one address (429) so dates of birth cannot be guessed', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < LOGIN_GUESSES; i++) {
      const res = await json<{ error: string }>('/api/registration/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: DEMO_CANDIDATE, password: `1900-01-${String((i % 28) + 1).padStart(2, '0')}` }),
      });
      statuses.push(res.status);
    }
    expect(new Set(statuses)).toEqual(new Set([401, 429]));
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(LOGIN_GUESSES / 2);
  });
});
