// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useSyncExternalStore } from "react";

/**
 * FR-I21 — "Skip this review next time" for shared files. Per device, so it
 * lives in localStorage, not on the account.
 */
const KEY = "gctp.share.skipReview";
const EVENT = "gctp:share-review-pref";

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function setSkipShareReview(skip: boolean): void {
  try {
    if (skip) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    // Storage unavailable (private mode): the review just keeps showing.
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** `[skipReview, setSkipReview]`, kept in sync across components and tabs. */
export function useSkipShareReview(): [boolean, (skip: boolean) => void] {
  const skip = useSyncExternalStore(subscribe, read, () => false);
  const set = useCallback((next: boolean) => setSkipShareReview(next), []);
  return [skip, set];
}
