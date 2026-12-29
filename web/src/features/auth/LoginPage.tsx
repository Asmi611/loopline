import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Role } from '../../../../shared/contract';
import { ApiError, DEMO_USERS, api, setDemoUser } from '../../lib/api';

interface AuthUser {
  id: string;
  name: string;
  role: Role;
  block: string | null;
}

interface LoginResponse {
  user: AuthUser;
}

const RESIDENT_DEMOS = DEMO_USERS.filter((e) => e.startsWith('resident'));
const STAFF_DEMOS = DEMO_USERS.filter((e) => !e.startsWith('resident'));

export function LoginPage() {
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function doLogin(loginEmail: string, loginPassword: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { user } = await api<LoginResponse>('/auth/login', {
        method: 'POST',
        body: { email: loginEmail, password: loginPassword },
      });
      setDemoUser(null);
      if (user.role === 'warden' || user.role === 'admin') {
        navigate('/staff');
      } else {
        navigate('/');
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Could not sign in. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    await doLogin(email, password);
  }

  async function handleLogout() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api('/auth/logout', { method: 'POST' });
      setDemoUser(null);
    } catch (err) {
      if (err instanceof ApiError) setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page" style={{ maxWidth: 520 }}>
      <h1>Sign in</h1>
      <p className="muted" style={{ marginBottom: 16 }}>
        Sign in with your account or choose a synthetic demo account below.
      </p>

      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}

      <form className="card" onSubmit={handleSubmit}>
        <label htmlFor="login-email">Email</label>
        <input
          id="login-email"
          className="field"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={busy}
        />

        <label htmlFor="login-password">Password</label>
        <input
          id="login-password"
          className="field"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={busy}
        />

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Signing in...' : 'Sign in'}
          </button>
          <button className="btn" type="button" onClick={handleLogout} disabled={busy}>
            Sign out
          </button>
        </div>
      </form>

      <section className="card" aria-label="Demo accounts">
        <h2>Demo accounts, synthetic data</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          One-tap sign in (password: <code>demo1234</code>).
        </p>

        <div className="login-group-label">Residents</div>
        <div className="login-demo-grid">
          {RESIDENT_DEMOS.map((demoEmail) => (
            <button
              key={demoEmail}
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => doLogin(demoEmail, 'demo1234')}
            >
              {demoEmail.replace('@demo.test', '')}
            </button>
          ))}
        </div>

        <div className="login-group-label">Staff</div>
        <div className="login-demo-grid">
          {STAFF_DEMOS.map((demoEmail) => (
            <button
              key={demoEmail}
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => doLogin(demoEmail, 'demo1234')}
            >
              {demoEmail.replace('@demo.test', '')}
            </button>
          ))}
        </div>
      </section>
    </main>
  );
}

export default LoginPage;
