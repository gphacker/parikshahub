import { useState, type FormEvent } from 'react';
import { ApiError, login, type Session } from '../api.js';
import { Apply } from './Apply.js';

type Props = { onLogin: (s: Session) => void };

function signInError(err: unknown): string {
  if (err instanceof ApiError && err.status === 401) return 'Those details did not match. Check your applicant ID and date of birth.';
  if (err instanceof ApiError && err.status === 429) return 'Too many sign-in attempts. Wait a minute, then try again.';
  return 'Could not sign in right now. Try again.';
}

export function Login({ onLogin }: Props) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const [isApplying, setIsApplying] = useState(false);

  if (isApplying) return <Apply onCancel={() => setIsApplying(false)} />;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setIsBusy(true);
    setError(undefined);
    try {
      onLogin(await login(username.trim(), password));
    } catch (err) {
      setError(signInError(err));
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <section>
      <h2>Sign in</h2>
      <p className="muted">Candidates: your applicant ID and date of birth (YYYY-MM-DD). Staff: your username and password.</p>
      <form onSubmit={handleSubmit}>
        <label htmlFor="username">Applicant ID or username</label>
        <input id="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
        <label htmlFor="password">Date of birth or password</label>
        <input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        <div>
          <button type="submit" disabled={isBusy}>
            {isBusy ? 'Signing in…' : 'Sign in'}
          </button>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
      <p className="muted" style={{ marginTop: 16 }}>
        New candidate?{' '}
        <button type="button" onClick={() => setIsApplying(true)}>
          Apply for the exam
        </button>
      </p>
    </section>
  );
}
