import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PayFee } from '../src/pages/PayFee.js';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const session = { token: 't', sub: 'A0000042', role: 'candidate' as const };

afterEach(cleanup);

describe('PayFee', () => {
  it('starts a payment, waits for the gateway to confirm it, then reports it paid', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(201, { intentId: 'i1', status: 'PENDING' }))
      .mockResolvedValueOnce(json(200, { status: 'UNPAID' }))
      .mockResolvedValueOnce(json(200, { status: 'PAID', paidAt: '2026-12-05T10:00:00Z' }));
    const onPaid = vi.fn();
    render(<PayFee session={session} onPaid={onPaid} pollMs={5} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Pay application fee (₹500)' }));

    await vi.waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/payments/applicants/A0000042/intents');
    expect(fetchMock.mock.calls[0]![1]!.method).toBe('POST');
  });

  it('explains when the application is still being processed', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(404, { error: 'not_registered' }));
    render(<PayFee session={session} onPaid={() => {}} pollMs={5} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Pay application fee (₹500)' }));

    expect((await screen.findByRole('alert')).textContent).toContain('still being processed');
  });

  it('reports a fee that was already paid instead of charging again', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(409, { error: 'already_paid' }));
    const onPaid = vi.fn();
    render(<PayFee session={session} onPaid={onPaid} pollMs={5} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Pay application fee (₹500)' }));

    await vi.waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1));
  });
});
