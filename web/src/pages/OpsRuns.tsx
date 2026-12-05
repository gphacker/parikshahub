import { useEffect, useState } from 'react';
import { getJson, optional, type Session } from '../api.js';

type AllocationRun = { runId: string; mode: string; status: string; allocationVersion: number | null; createdAt: string; reasons: string[] };
type RecomputeRun = { runId: string; keySetVersion: number; status: string; reason: string | null; chunkCount: number | null; createdAt: string };
type CardRun = { allocationVersion: number; status: string; expected: number; cards: Record<string, number> };
type Runs = { allocation: AllocationRun[]; recompute: RecomputeRun[]; cards: CardRun | null };

const REFRESH_MS = 5000;
const when = (iso: string) => new Date(iso).toLocaleString();

async function loadRuns(token: string): Promise<Runs> {
  const [{ runs: allocation }, { runs: recompute }] = await Promise.all([
    getJson<{ runs: AllocationRun[] }>('allocation', '/runs', token),
    getJson<{ runs: RecomputeRun[] }>('scoring', '/recompute-runs', token),
  ]);
  const latest = allocation.find((r) => r.status === 'FINALISED' && r.allocationVersion !== null);
  const cards = latest ? await optional(getJson<CardRun>('admit-cards', `/runs/${latest.allocationVersion}`, token)) : null;
  return { allocation, recompute, cards };
}

export function OpsRuns({ session }: { session: Session }) {
  const [runs, setRuns] = useState<Runs>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let isCurrent = true;
    const refresh = () =>
      loadRuns(session.token)
        .then((r) => {
          if (!isCurrent) return;
          setRuns(r);
          setError(undefined);
        })
        .catch(() => isCurrent && setError('Could not refresh run status; retrying.'));
    void refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      isCurrent = false;
      clearInterval(timer);
    };
  }, [session.token]);

  if (!runs) return error ? <p className="error" role="alert">{error}</p> : <p className="muted">Loading…</p>;

  return (
    <>
      {error && <p className="error" role="alert">{error}</p>}
      <section>
        <h2>Admit cards</h2>
        {runs.cards ? (
          <p>
            Allocation v{runs.cards.allocationVersion}: <strong>{runs.cards.status}</strong> — {runs.cards.cards.GENERATED ?? 0} of {runs.cards.expected} generated,{' '}
            {runs.cards.cards.PENDING ?? 0} pending
          </p>
        ) : (
          <p className="muted">No finalised allocation yet.</p>
        )}
      </section>
      <section>
        <h2>Allocation runs</h2>
        <table>
          <thead>
            <tr>
              <th>Started</th>
              <th>Mode</th>
              <th>Status</th>
              <th>Version</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            {runs.allocation.map((r) => (
              <tr key={r.runId}>
                <td>{when(r.createdAt)}</td>
                <td>{r.mode}</td>
                <td>{r.status}</td>
                <td>{r.allocationVersion ?? '—'}</td>
                <td>{r.reasons.slice(0, 2).join(', ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section>
        <h2>Marks recomputes</h2>
        <table>
          <thead>
            <tr>
              <th>Started</th>
              <th>Key-set</th>
              <th>Status</th>
              <th>Chunks</th>
              <th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {runs.recompute.map((r) => (
              <tr key={r.runId}>
                <td>{when(r.createdAt)}</td>
                <td>v{r.keySetVersion}</td>
                <td>{r.status}</td>
                <td>{r.chunkCount ?? '—'}</td>
                <td>{r.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
