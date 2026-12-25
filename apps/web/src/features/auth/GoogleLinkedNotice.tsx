// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from "react";
import { Link } from "@tanstack/react-router";
import { GOOGLE_LINKED_PARAM } from "@gctp/shared/auth";
import { useAuth } from "./AuthProvider.js";

/** Screen readers announce a live region's changes, not what it starts with. */
const ANNOUNCE_AFTER_MS = 500;

/** What can be open on top: dialogs, menus, the admin tools, drawing an area. */
const OPEN_ON_TOP = [
  '[aria-modal="true"]',
  '[role="menu"]',
  '[aria-haspopup][aria-expanded="true"]',
  "#tools-drawer",
  '.map-draw-area-btn[aria-pressed="true"]',
].join(", ");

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

/** Continue at the page's main part, or its title on a page without one. */
function focusPage(): void {
  const target =
    document.querySelector<HTMLElement>("main") ??
    document.querySelector<HTMLElement>("h1");
  if (!target) return;
  if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
  target.focus({ preventScroll: true });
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
  const [filled, setFilled] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const showing = open && isAuthenticated;

  const close = useCallback(() => {
    // Leave the focus alone when the user is already busy elsewhere.
    const at = document.activeElement;
    const moveFocus =
      !at || at === document.body || box.current?.contains(at) === true;
    linked = false;
    setOpen(false);
    if (moveFocus) focusPage();
  }, []);

  useEffect(() => {
    const clean = addressWithoutMarker();
    if (clean !== null)
      window.history.replaceState(window.history.state, "", clean);
  }, []);

  // Not for whoever signs in next on this page.
  useEffect(() => {
    if (isAuthenticated) return;
    linked = false;
    setOpen(false);
  }, [isAuthenticated]);

  useEffect(() => {
    if (!showing) return;
    const timer = window.setTimeout(() => setFilled(true), ANNOUNCE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [showing]);

  // One Escape closes one thing, and this message last. Capture on window: it
  // looks before anything else has handled the key and closed itself. Layout
  // effect: Escape works from the moment the message is there.
  useLayoutEffect(() => {
    if (!showing || !filled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.repeat) return;
      if (!document.querySelector(OPEN_ON_TOP)) close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [showing, filled, close]);

  if (!showing) return <>{children}</>;
  return (
    <div role="status">
      {filled && (
        <div ref={box} className="google-linked-notice">
          <p>
            Your account is now linked to Google. For safety we removed the
            earlier password, signed out other devices and disconnected paired
            devices. You can set a new password under{" "}
            <Link to="/account">Account</Link>. If you didn&rsquo;t set that
            password yourself, check your tours and their share links, and
            delete what you don&rsquo;t know.
          </p>
          <button type="button" onClick={close}>
            Close
          </button>
        </div>
      )}
    </div>
  );
}
