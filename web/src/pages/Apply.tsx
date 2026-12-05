import { useState, type FormEvent } from 'react';
import { ApiError, postJson } from '../api.js';
import { DISTRICTS } from '../districts.js';

type Props = { onCancel: () => void };
type Prefs = readonly [string, string, string];

const CHOICES = ['First', 'Second', 'Third'] as const;
const DEFAULT_PREFS: Prefs = [DISTRICTS[0]!, DISTRICTS[1]!, DISTRICTS[2]!];

function applyError(err: unknown): string {
  if (err instanceof ApiError && err.status === 400) return 'Check the details: your full name, a real date of birth (YYYY-MM-DD) and three different districts.';
  if (err instanceof ApiError && err.status === 429) return 'Too many attempts. Wait a minute, then try again.';
  return 'Could not submit your application right now. Try again.';
}

export function Apply({ onCancel }: Props) {
  const [name, setName] = useState('');
  const [dob, setDob] = useState('');
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [needsGroundFloor, setNeedsGroundFloor] = useState(false);
  const [needsScribe, setNeedsScribe] = useState(false);
  const [applicationNo, setApplicationNo] = useState<string>();
  const [error, setError] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);

  const choosePref = (index: number, district: string) => setPrefs((current) => current.map((d, i) => (i === index ? district : d)) as unknown as Prefs);

  function handleScribe(checked: boolean) {
    setNeedsScribe(checked);
    if (checked) setNeedsGroundFloor(true); // a scribe seat is always on the ground floor
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setIsBusy(true);
    setError(undefined);
    try {
      const { applicantId } = await postJson<{ applicantId: string }>('registration', '/applicants', {
        name: name.trim(),
        dob,
        districtPrefs: prefs,
        needsGroundFloor,
        needsScribe,
      });
      setApplicationNo(applicantId);
    } catch (err) {
      setError(applyError(err));
    } finally {
      setIsBusy(false);
    }
  }

  if (applicationNo) {
    return (
      <section>
        <h2>Application submitted</h2>
        <p>
          Your application number is <strong>{applicationNo}</strong>. Note it down: you sign in with it and your date of birth, then pay the application fee.
        </p>
        <button onClick={onCancel}>Go to sign in</button>
      </section>
    );
  }

  return (
    <section>
      <h2>Apply for the exam</h2>
      <form onSubmit={handleSubmit}>
        <label htmlFor="apply-name">Full name</label>
        <input id="apply-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required />
        <label htmlFor="apply-dob">Date of birth (YYYY-MM-DD)</label>
        <input id="apply-dob" value={dob} onChange={(e) => setDob(e.target.value)} pattern="\d{4}-\d{2}-\d{2}" placeholder="2002-03-14" required />
        {CHOICES.map((choice, i) => (
          <div key={choice}>
            <label htmlFor={`apply-pref-${i}`}>{choice} choice district</label>
            <select id={`apply-pref-${i}`} value={prefs[i]} onChange={(e) => choosePref(i, e.target.value)}>
              {DISTRICTS.filter((d) => !prefs.some((chosen, j) => j !== i && chosen === d)).map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
        ))}
        <div>
          <input id="apply-ground" type="checkbox" checked={needsGroundFloor} disabled={needsScribe} onChange={(e) => setNeedsGroundFloor(e.target.checked)} />
          <label htmlFor="apply-ground">I need a ground-floor seat</label>
        </div>
        <div>
          <input id="apply-scribe" type="checkbox" checked={needsScribe} onChange={(e) => handleScribe(e.target.checked)} />
          <label htmlFor="apply-scribe">I need a scribe</label>
        </div>
        <div>
          <button type="submit" disabled={isBusy}>
            {isBusy ? 'Submitting…' : 'Submit application'}
          </button>{' '}
          <button type="button" onClick={onCancel}>
            Back to sign in
          </button>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}
