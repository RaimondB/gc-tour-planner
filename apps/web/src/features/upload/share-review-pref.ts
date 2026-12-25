// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useSyncExternalStore } from "react";
import {
  accountKey,
  readStored,
  writeStored,
} from "../../lib/account-storage.js";

/**
 * FR-I21 — "Skip this review next time" for shared files. Kept in this
 * browser for the signed-in account.
 */
const NAME = "share.skipReview";
const EVENT = "gctp:share-review-pref";

function read(): boolean {
  return readStored(accountKey(NAME)) === "1";
}

export function setSkipShareReview(skip: boolean): void {
  writeStored(accountKey(NAME), skip ? "1" : null);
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
