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
    <main className="page">
      <h1>Sign in</h1>
      <p className="muted">Sign in with your account or choose a synthetic demo account below.</p>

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

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Signing in...' : 'Sign in'}
          </button>
          <button className="btn" type="button" onClick={handleLogout} disabled={busy}>
            Sign out
          </button>
        </div>
      </form>

      <section className="card" aria-label="Demo accounts">
        <h2 style={{ marginTop: 0, fontSize: '1.05rem' }}>Demo accounts, synthetic data</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          One-tap sign in (password: <code>demo1234</code>).
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {DEMO_USERS.map((demoEmail) => (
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
