import { useState } from 'react';
import { ApiError, getJson, postJson, type Session } from '../api.js';

type Props = { session: Session; onPaid: () => void; pollMs?: number };

const DEFAULT_POLL_MS = 1500;
const MAX_POLLS = 40; // about a minute at the default interval
const SETTLED = new Set(['PAID', 'WAIVED']);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function payError(err: unknown): string {
  if (err instanceof ApiError && err.status === 404) return 'Your application is still being processed. Try again in a moment.';
  return 'Could not start the payment right now. Try again.';
}

/** Starts the fee payment, then waits for the gateway's confirmation (callback plus status query) to mark the fee PAID. */
export function PayFee({ session, onPaid, pollMs = DEFAULT_POLL_MS }: Props) {
  const [isPaying, setIsPaying] = useState(false);
  const [error, setError] = useState<string>();

  async function handlePay() {
    const id = encodeURIComponent(session.sub);
    setIsPaying(true);
    setError(undefined);
    try {
      await postJson('payments', `/applicants/${id}/intents`, {}, session.token);
      for (let i = 0; i < MAX_POLLS; i++) {
        await sleep(pollMs);
        const fee = await getJson<{ status: string }>('payments', `/applicants/${id}/fee`, session.token);
        if (SETTLED.has(fee.status)) return onPaid();
      }
      setError('The payment is still being confirmed. Refresh this page in a minute.');
    } catch (err) {
      // A fee already paid or waived is a success for the candidate: show it instead of charging again.
      if (err instanceof ApiError && err.status === 409) return onPaid();
      setError(payError(err));
    }
    setIsPaying(false);
  }

  return (
    <>
      <button onClick={handlePay} disabled={isPaying}>
        {isPaying ? 'Waiting for the payment to be confirmed…' : 'Pay application fee (₹500)'}
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
