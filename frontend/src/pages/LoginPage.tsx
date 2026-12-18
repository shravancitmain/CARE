import { useState, type FormEvent } from 'react';
import { signInWithEmail } from '../services/authService';

interface LoginPageProps {
  onSwitchToSignUp: () => void;
}

export function LoginPage({ onSwitchToSignUp }: LoginPageProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setErrorMessage(null);

    const cleanedEmail = email.trim();
    if (!cleanedEmail || !password) {
      setErrorMessage('Please enter both your email and password.');
      return;
    }

    setSubmitting(true);
    try {
      await signInWithEmail(cleanedEmail, password);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="auth-container">
      <div className="card stack">
        <div>
          <h2>Sign In</h2>
          <p className="muted">Access your CARE shelf and product records.</p>
        </div>

        <form className="stack" onSubmit={handleSubmit}>
          <label className="field">
            <span>Email</span>
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              disabled={submitting}
              required
            />
          </label>

          <label className="field">
            <span>Password</span>
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Enter your password"
              autoComplete="current-password"
              disabled={submitting}
              required
            />
          </label>

          {errorMessage && (
            <div className="alert-error" role="alert">
              {errorMessage}
            </div>
          )}

          <button type="submit" className="btn-primary" disabled={submitting}>
            {submitting ? 'Signing in...' : 'Sign In'}
          </button>
        </form>

        <div className="auth-footer">
          <span className="muted">New to CARE?</span>
          <button
            type="button"
            className="btn-link"
            onClick={onSwitchToSignUp}
            disabled={submitting}
          >
            Create an account
          </button>
        </div>
      </div>
    </section>
  );
}
