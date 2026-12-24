import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ErrorBanner } from '../components/Common';

export function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const { user, login, register } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<Error | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  if (user) return <Navigate to="/workspaces" replace />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(undefined);
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      setError(new Error('Enter a valid email address.'));
      return;
    }
    if (password.length < 12) {
      setError(new Error('Password must be at least 12 characters.'));
      return;
    }
    setBusy(true);
    try {
      if (mode === 'login') await login(email, password);
      else await register(email, password, displayName.trim() || email.split('@')[0] || 'User');
      navigate('/workspaces', { replace: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error('Authentication failed.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="panel w-full max-w-md p-6">
        <div className="mb-6">
          <div className="text-lg font-semibold tracking-tight">Resumable</div>
          <div className="faint mono mt-1 text-xs">durable execution for AI workflows</div>
        </div>
        <h1 className="text-xl font-semibold">{mode === 'login' ? 'Sign in' : 'Create account'}</h1>
        <p className="muted mt-1 text-sm">
          {mode === 'login'
            ? 'Use your local Resumable account. Sessions use secure HTTP-only cookies.'
            : 'Create a local account. No hosted credentials are stored.'}
        </p>
        <form className="mt-5 flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
          <ErrorBanner error={error} />
          {mode === 'register' ? (
            <div>
              <label className="label" htmlFor="display-name">
                Display name
              </label>
              <input
                id="display-name"
                className="input"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                autoComplete="name"
              />
            </div>
          ) : null}
          <div>
            <label className="label" htmlFor="email">
              Email
            </label>
            <input
              id="email"
              className="input"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="email"
              required
            />
          </div>
          <div>
            <label className="label" htmlFor="password">
              Password
            </label>
            <input
              id="password"
              className="input"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              required
              minLength={12}
            />
          </div>
          <button className="btn btn-primary mt-2" disabled={busy} type="submit">
            {busy ? 'Working…' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>
        <p className="muted mt-4 text-sm">
          {mode === 'login' ? (
            <>
              No account?{' '}
              <Link className="accent" to="/register">
                Register
              </Link>
            </>
          ) : (
            <>
              Already registered?{' '}
              <Link className="accent" to="/login">
                Sign in
              </Link>
            </>
          )}
        </p>
      </div>
    </main>
  );
}
