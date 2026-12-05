import { describe, expect, it } from 'vitest';
import { DEMO_CANDIDATE, DEMO_DOB } from '../src/demo.js';

const EDGE = process.env.EDGE_URL ?? 'http://edge:80';
const LOGIN_GUESSES = 30;
const WAIT_MS = 30_000;

async function until(check: () => Promise<boolean>, ms = WAIT_MS): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('condition not reached');
}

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

  it('lets a new candidate apply, sign in and pay the fee, as the Apply and Pay pages do', async () => {
    const dob = '2002-03-14';
    const applied = await json<{ applicantId: string }>('/api/registration/applicants', {
      method: 'POST',
      body: JSON.stringify({ name: 'Fresh Candidate', dob, districtPrefs: ['D04', 'D01', 'D17'], needsGroundFloor: false, needsScribe: false }),
    });
    expect(applied.status).toBe(201);
    const id = applied.body.applicantId;
    const login = await json<{ token: string }>('/api/registration/auth/login', { method: 'POST', body: JSON.stringify({ username: id, password: dob }) });
    expect(login.status).toBe(200);
    const auth = { authorization: `Bearer ${login.body.token}` };

    // The fee account is projected from applicant.registered; the Pay page tells the candidate to retry until then.
    await until(async () => (await json(`/api/payments/applicants/${id}/fee`, { headers: auth })).status === 200);
    const intent = await json<{ status: string }>(`/api/payments/applicants/${id}/intents`, { method: 'POST', headers: auth, body: '{}' });
    expect([200, 201, 202]).toContain(intent.status);
    await until(async () => (await json<{ status: string }>(`/api/payments/applicants/${id}/fee`, { headers: auth })).body.status === 'PAID');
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
