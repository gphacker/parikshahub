import { useState } from 'react';
import { clearSession, loadSession, type Session } from './api.js';
import { CandidateStatus } from './pages/CandidateStatus.js';
import { Login } from './pages/Login.js';
import { OpsRuns } from './pages/OpsRuns.js';

const STAFF_ROLES = new Set(['ops', 'board-admin']);

export function App() {
  const [session, setSession] = useState<Session | undefined>(loadSession);
  const signOut = () => {
    clearSession();
    setSession(undefined);
  };

  return (
    <>
      <header>
        <strong>ParikshaHub</strong>
        {session && (
          <span>
            <span className="muted" style={{ color: '#cdd6e4', marginRight: 12 }}>
              {session.sub} ({session.role})
            </span>
            <button onClick={signOut}>Sign out</button>
          </span>
        )}
      </header>
      <main>
        {!session && <Login onLogin={setSession} />}
        {session?.role === 'candidate' && <CandidateStatus session={session} />}
        {session && STAFF_ROLES.has(session.role) && <OpsRuns session={session} />}
        {session && session.role !== 'candidate' && !STAFF_ROLES.has(session.role) && (
          <section>
            <p>This web page is for candidates and exam operations staff. Hubs and departments use their own APIs.</p>
          </section>
        )}
      </main>
    </>
  );
}
