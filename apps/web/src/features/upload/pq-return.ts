// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useState } from "react";

/**
 * FR-I21 — "back from geocaching.com". Tapping the Pocket Queries link records
 * when; coming back to the app within the window offers to import the file
 * just downloaded. localStorage, not sessionStorage: Android may kill the app
 * while the user is in the geocaching.com tab, and the card must survive that.
 */
const KEY = "gctp.pq.openedAt";
export const PQ_RETURN_WINDOW_MS = 30 * 60 * 1000;
/** A reload this soon after the tap isn't a return. */
const MIN_AWAY_MS = 2000;

export function markPqLinkOpened(now = Date.now()): void {
  try {
    localStorage.setItem(KEY, String(now));
  } catch {
    // No storage: the card just won't appear.
  }
}

export function clearPqLinkOpened(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}

/** When the link was tapped, if that's still within the return window. */
export function pqLinkOpenedAt(now = Date.now()): number | null {
  let at: number;
  try {
    at = Number(localStorage.getItem(KEY));
  } catch {
    return null;
  }
  if (!at) return null;
  if (now - at > PQ_RETURN_WINDOW_MS) {
    clearPqLinkOpened();
    return null;
  }
  return at;
}

/**
 * `show` turns true when the user comes back after tapping the link: the page
 * went hidden and visible again, or the app (re)started with a recent tap.
 */
export function usePqReturn(): { show: boolean; dismiss: () => void } {
  const [show, setShow] = useState(false);

  useEffect(() => {
    const at = pqLinkOpenedAt();
    if (at !== null && Date.now() - at > MIN_AWAY_MS) setShow(true);

    let away = false;
    const onVisibility = () => {
      if (pqLinkOpenedAt() === null) return;
      if (document.visibilityState === "hidden") away = true;
      else if (away) setShow(true);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const dismiss = useCallback(() => {
    clearPqLinkOpened();
    setShow(false);
  }, []);

  return { show, dismiss };
}

/** True inside an installed app window, where the external tab has a ✕. */
export function isStandaloneApp(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches
  );
}
