// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useState, type JSX, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { GOOGLE_LINKED_PARAM } from "@gctp/shared/auth";
import { useAuth } from "./AuthProvider.js";

// Read when the app loads: the router's first redirect drops the query. Kept
// outside the component until the message is closed, so that a remount of the
// root route doesn't lose it; a reload does (the address is clean by then).
let linked = new URLSearchParams(window.location.search).has(
  GOOGLE_LINKED_PARAM,
);

/** The current address without the marker; null when it isn't there. */
function addressWithoutMarker(): string | null {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(GOOGLE_LINKED_PARAM)) return null;
  url.searchParams.delete(GOOGLE_LINKED_PARAM);
  return url.pathname + url.search + url.hash;
}

/**
 * Message after the first Google sign-in to an account that existed already
 * (FR-P5b). One notice at a time: `children`, the other notices, show once this
 * one is closed.
 */
export function GoogleLinkedNotice({
  children,
}: {
  children?: ReactNode;
}): JSX.Element {
  const { isAuthenticated } = useAuth();
  const [open, setOpen] = useState(linked);

  const close = () => {
    linked = false;
    setOpen(false);
  };

  useEffect(() => {
    const clean = addressWithoutMarker();
    if (clean !== null)
      window.history.replaceState(window.history.state, "", clean);
  }, []);

  // Not for whoever signs in next on this page.
  useEffect(() => {
    if (!isAuthenticated) close();
  }, [isAuthenticated]);

  if (!open || !isAuthenticated) return <>{children}</>;
  return (
    <div className="google-linked-notice" role="status">
      <p>
        Your account is now linked to Google. For safety we removed the earlier
        password, signed out other devices and disconnected paired devices. You
        can set a new password under <Link to="/account">Account</Link>. If you
        didn&rsquo;t set that password yourself, check your tours and delete
        what you don&rsquo;t know.
      </p>
      <button type="button" onClick={close}>
        Close
      </button>
    </div>
  );
}
