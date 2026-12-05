import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CandidateStatus } from '../src/pages/CandidateStatus.js';
import { Login } from '../src/pages/Login.js';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const session = { token: 't', sub: 'A0000042', role: 'candidate' as const };

/** Answers each status-page request by path; anything not listed is a 404 ("not yet"). */
function serve(routes: Record<string, unknown>) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    const match = Object.keys(routes).find((path) => url.endsWith(path));
    return match ? json(200, routes[match]) : json(404, { error: 'not_found' });
  });
}

afterEach(cleanup);

describe('sign-in screen', () => {
  it('opens the application form for a new candidate and comes back', async () => {
    const user = userEvent.setup();
    render(<Login onLogin={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Apply for the exam' }));
    expect(screen.getByRole('heading', { name: 'Apply for the exam' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Back to sign in' }));
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy();
  });
});

describe('candidate status', () => {
  it('offers to pay an unpaid fee', async () => {
    serve({ '/fee': { status: 'UNPAID' } });
    render(<CandidateStatus session={session} />);
    expect(await screen.findByRole('button', { name: 'Pay application fee (₹500)' })).toBeTruthy();
  });

  it('does not offer payment once the fee is paid', async () => {
    serve({ '/fee': { status: 'PAID', paidAt: '2026-12-05T10:00:00Z' } });
    render(<CandidateStatus session={session} />);
    expect(await screen.findByText(/^PAID on/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pay application fee (₹500)' })).toBeNull();
  });
});
