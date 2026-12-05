import { useEffect, useState } from 'react';
import { getBlob, getJson, optional, type Session } from '../api.js';
import { PayFee } from './PayFee.js';

type Fee = { status: string; paidAt?: string };
type Seat = { centreCode: string; districtId: string; shift: number; seatNo: number; allocationVersion: number };
type Card = { status: string; allocationVersion: number; downloadUrl?: string };
type DiffItem = { qNo: number; answer: string; deltaQuarters: number; reason: string; before: { correct: string[] }; after: { correct: string[]; dropped: boolean } };
type History = { versions: Array<{ keySetVersion: number; kind: string; rawQuarters: number | null; normalised: string | null }>; diff: DiffItem[] };
type Status = { fee: Fee | null; seat: Seat | null; card: Card | null; history: History | null };

const SHIFT_TIMES: Record<number, string> = { 1: '09:00–11:00', 2: '13:00–15:00', 3: '17:00–19:00' };
const marks = (quarters: number | null) => (quarters === null ? '—' : (quarters / 4).toFixed(2));

async function loadStatus({ sub, token }: Session): Promise<Status> {
  const id = encodeURIComponent(sub);
  const [fee, seat, card, history] = await Promise.all([
    optional(getJson<Fee>('payments', `/applicants/${id}/fee`, token)),
    optional(getJson<Seat>('allocation', `/candidates/${id}/seat`, token)),
    optional(getJson<Card>('admit-cards', `/candidates/${id}/admit-card`, token)),
    optional(getJson<History>('scoring', `/candidates/${id}/marks/history`, token)),
  ]);
  return { fee, seat, card, history };
}

export function CandidateStatus({ session }: { session: Session }) {
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState<string>();
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    let isCurrent = true;
    loadStatus(session)
      .then((s) => isCurrent && setStatus(s))
      .catch(() => isCurrent && setError('Could not load your status. Refresh to try again.'));
    return () => {
      isCurrent = false;
    };
  }, [session, reloads]);

  async function handleDownload(url: string) {
    try {
      const pdf = await getBlob('admit-cards', url, session.token);
      window.open(URL.createObjectURL(pdf), '_blank', 'noopener');
    } catch {
      setError('Could not download the admit card. Try again.');
    }
  }

  if (error) return <p className="error" role="alert">{error}</p>;
  if (!status) return <p className="muted">Loading…</p>;
  const { fee, seat, card, history } = status;

  return (
    <>
      <section>
        <h2>Application fee</h2>
        {fee ? <p>{fee.status}{fee.paidAt ? ` on ${new Date(fee.paidAt).toLocaleString()}` : ''}</p> : <p className="muted">No fee record yet.</p>}
        {(!fee || fee.status === 'UNPAID') && <PayFee session={session} onPaid={() => setReloads((n) => n + 1)} />}
      </section>
      <section>
        <h2>Exam centre</h2>
        {seat ? (
          <p>
            Centre <strong>{seat.centreCode}</strong> (district {seat.districtId}), shift {seat.shift} ({SHIFT_TIMES[seat.shift]}), seat {seat.seatNo}
          </p>
        ) : (
          <p className="muted">Centres have not been allocated yet.</p>
        )}
      </section>
      <section>
        <h2>Admit card</h2>
        {card?.downloadUrl ? (
          <button onClick={() => handleDownload(card.downloadUrl!)}>Download admit card (PDF)</button>
        ) : (
          <p className="muted">{card ? `Admit card status: ${card.status}` : 'Admit cards have not been issued yet.'}</p>
        )}
      </section>
      <section>
        <h2>Marks</h2>
        {history && history.versions.length ? <MarksHistory history={history} /> : <p className="muted">No marks published yet.</p>}
      </section>
    </>
  );
}

function MarksHistory({ history }: { history: History }) {
  return (
    <>
      <table>
        <thead>
          <tr>
            <th>Answer key</th>
            <th>Raw marks</th>
            <th>Normalised</th>
          </tr>
        </thead>
        <tbody>
          {history.versions.map((v) => (
            <tr key={v.keySetVersion}>
              <td>
                v{v.keySetVersion} {v.kind.toLowerCase()}
              </td>
              <td>{marks(v.rawQuarters)}</td>
              <td>{v.normalised ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2 style={{ marginTop: 16 }}>Why your marks changed</h2>
      {history.diff.length === 0 ? (
        <p className="muted">The key changes did not affect your answers.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Question</th>
              <th>Your answer</th>
              <th>Key change</th>
              <th>Change in marks</th>
            </tr>
          </thead>
          <tbody>
            {history.diff.map((d) => (
              <tr key={d.qNo}>
                <td>Q{d.qNo}</td>
                <td>{d.answer === '-' ? 'blank' : d.answer}</td>
                <td>{d.after.dropped ? 'question dropped' : `${d.before.correct.join('/')} → ${d.after.correct.join('/')}`}</td>
                <td>{(d.deltaQuarters / 4 >= 0 ? '+' : '') + (d.deltaQuarters / 4).toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
