// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../../lib/api.js";
import {
  useOnline,
  useReportNoAnswer,
  useTimesBack,
} from "../shell/ConnectivityProvider.js";
import { useAuth } from "./AuthProvider.js";

const NO_CONNECTION = "Sign-out failed. It needs a connection.";
const SERVER_FAILED = "Sign-out failed. Retry.";

/**
 * Signing out for a page that shows how it goes (FR-P6). Only the server can
 * end the session, so without a connection the user stays signed in.
 */
export function useSignOut(): {
  /** True once signed out. Does nothing while an earlier call is busy. */
  signOut: () => Promise<boolean>;
  busy: boolean;
  /** Why the last try failed, until it is no longer of use. */
  error: string | null;
  dismissError: () => void;
} {
  const { logout } = useAuth();
  const online = useOnline();
  const reportNoAnswer = useReportNoAnswer();
  const timesBack = useTimesBack();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dismissError = useCallback(() => setError(null), []);

  // The connection is back: the message no longer holds.
  useEffect(() => setError(null), [timesBack]);

  const signOut = useCallback(async () => {
    if (running.current) return false;
    if (!online) {
      setError(NO_CONNECTION);
      return false;
    }
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await logout();
      return true;
    } catch (err) {
      // By what went wrong: the app notices a lost connection much later.
      if (err instanceof ApiError) setError(SERVER_FAILED);
      else {
        setError(NO_CONNECTION);
        reportNoAnswer();
      }
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, [logout, online, reportNoAnswer]);

  return { signOut, busy, error, dismissError };
}
