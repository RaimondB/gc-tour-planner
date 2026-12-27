// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useState, type FormEvent, type JSX } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useAuth } from "./AuthProvider.js";
import { loginErrorMessage } from "./auth-messages.js";

export interface LoginSearch {
  /** Someone shared a file while signed out; it wasn't kept (FR-I21). */
  share?: "again";
  /** The session has ended, without a sign-out (FR-P7). */
  session?: "ended";
  /** The API sent the browser here: no sign-in came of it (FR-P4). */
  google?: "failed";
}

/** Public `/login` route — establishes a session, then redirects to `/`. */
export function LoginPage(): JSX.Element {
  const { login, isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const { share, session, google } = useSearch({ from: "/login" });
  const notice = share
    ? "Sign in, then share the file again."
    : session && "You've been signed out. Sign in to continue.";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(
    google ? "Google sign-in wasn't completed. Please try again." : null,
  );
  const [pending, setPending] = useState(false);

  // Redirect away once authenticated — covers both a fresh login and landing
  // here with an existing session. The `/` route's beforeLoad guards the
  // reverse direction (anonymous → /login). Going back doesn't lead here again:
  // the message was about this one time.
  useEffect(() => {
    if (isAuthenticated) void navigate({ to: "/", replace: true });
  }, [isAuthenticated, navigate]);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setPending(true);
    try {
      await login({ email, password });
      // Navigation handled by the effect once `isAuthenticated` flips true.
    } catch (err) {
      setError(loginErrorMessage(err));
      setPending(false);
    }
  };

  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={onSubmit} noValidate>
        <h1 className="auth-card__title">Sign in</h1>
        <p className="auth-card__subtitle">gc-tour-planner</p>

        {notice && (
          <p className="auth-notice" role="status" id="login-notice">
            {notice}
          </p>
        )}

        {error && (
          <p className="auth-error" role="alert" id="login-error">
            {error}
          </p>
        )}

        <label className="auth-field">
          <span>Email</span>
          <input
            type="email"
            name="email"
            autoComplete="email"
            aria-describedby={error ? "login-error" : notice && "login-notice"}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </label>

        <label className="auth-field">
          <span>Password</span>
          <input
            type="password"
            name="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>

        <button type="submit" className="auth-submit" disabled={pending}>
          {pending ? "Signing in…" : "Sign in"}
        </button>

        <a className="auth-oauth" href="/api/auth/google">
          Continue with Google
        </a>

        <p className="auth-switch">
          No account?{" "}
          <Link to="/register" replace={!!(notice || google)}>
            Create one
          </Link>
        </p>
        <p className="auth-switch">
          <Link to="/privacy">Privacy policy</Link> — what GCTP stores about you
          and why.
        </p>
      </form>
    </div>
  );
}
