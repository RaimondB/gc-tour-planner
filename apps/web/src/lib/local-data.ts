// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  accountEpoch,
  EPOCH_CACHE,
  markEpochForServiceWorker,
  markedAccount,
} from "./account-epoch.js";
import {
  clearWalk,
  loadUnsentFinds,
  loadWalk,
  removeUnsentFind,
} from "../features/walk/walk-store.js";
import {
  labelStoredItems,
  removeForAllAccounts,
  removeItemsOf,
} from "./account-storage.js";
import { deleteSharedBatchesOf, labelSharedBatches } from "./shared-files.js";
import {
  deleteToursOf,
  deleteUnlabelledTours,
  pruneCachedTours,
} from "./tour-cache.js";

/**
 * Remove everything GCTP keeps in this browser for one account (FR-P15: after
 * it is deleted nothing of it should remain here either): settings, offline
 * tours, shared files, its walk and unsent finds. Its session's copies are
 * already gone (`clearAccountCopies`). What belongs to another account stays,
 * and so does a walk without an account.
 */
export async function removeAccountData(account: string): Promise<void> {
  removeItemsOf(account);
  await deleteToursOf(account);
  // Unsent finds after the walk: an ended walk leaves its own there.
  if ((await loadWalk())?.userId === account) await clearWalk();
  for (const cacheId of await loadUnsentFinds(account))
    await removeUnsentFind(account, cacheId);
  await deleteSharedBatchesOf(account).catch(() => {
    /* Cache Storage unavailable: nothing was stored in it either */
  });
}

/**
 * For cleaning up before a page opens: the returned function waits for a step,
 * but all steps together no longer than `ms`, and a step that fails counts as
 * done. A browser whose storage refuses or never answers still opens the page.
 */
export function timeLimit(
  ms = 3000,
): <T>(step: Promise<T>) => Promise<T | undefined> {
  const end = new Promise<undefined>((resolve) =>
    setTimeout(() => resolve(undefined), ms),
  );
  return (step) => Promise.race([step.catch(() => undefined), end]);
}

/**
 * The service worker's list of what it stored and when. It names addresses,
 * and with them ids. Emptied, not deleted: the worker keeps it open.
 */
function clearCacheTimes(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve();
    try {
      const req = indexedDB.open("workbox-expiration");
      // It doesn't exist: leave the making of it to the worker.
      req.onupgradeneeded = () => req.transaction?.abort();
      req.onerror = req.onblocked = () => resolve();
      req.onsuccess = () => {
        const db = req.result;
        const done = () => {
          db.close();
          resolve();
        };
        if (!db.objectStoreNames.contains("cache-entries")) return done();
        const tx = db.transaction("cache-entries", "readwrite");
        tx.objectStore("cache-entries").clear();
        tx.oncomplete = tx.onerror = tx.onabort = done;
      };
    } catch {
      resolve();
    }
  });
}

/** The service worker's runtime caches with answers for the signed-in account. */
export const ACCOUNT_CACHES = ["auth-me", "saved-tours"] as const;

/**
 * Remove the account's data that doesn't outlive its session: the offline
 * tours, the opened tour, the service worker's stored answers and a download
 * that is waiting. Called when an account ends or changes, before the next one
 * becomes visible. The settings stay, under the account's id, and so do unsent
 * finds and the walk (`gctp-walk`, FR-W6).
 */
export async function clearAccountCopies(): Promise<void> {
  removeForAllAccounts("opened-tour-id");
  // The step that shows that tour has nothing to show without it.
  removeForAllAccounts("ui:active-step", "tour");
  // Not awaited: later writes come after this one, so nothing depends on a
  // slow IndexedDB.
  void pruneCachedTours([]);
  if (typeof caches === "undefined") return;
  const since = accountEpoch();
  const isLatest = nextMark();
  // The mark goes first: an answer still on its way isn't stored after this.
  // Without room for a new mark the old one must go, which is a change too.
  await markEpochForServiceWorker(null, isLatest).catch(() =>
    removeMark(isLatest),
  );
  // A later change of account clears for itself, before its account is visible.
  if (accountEpoch() !== since) return;
  await Promise.all(
    [...ACCOUNT_CACHES, "gpx-downloads"].map((name) =>
      caches.delete(name).catch(() => false),
    ),
  );
  if (accountEpoch() === since) void clearCacheTimes();
}

let marks = 0;
/** Take a turn to write the mark: tells whether nobody did so since. */
function nextMark(): () => boolean {
  const mine = ++marks;
  return () => mine === marks;
}

async function removeMark(isLatest: () => boolean): Promise<void> {
  if (isLatest()) await caches.delete(EPOCH_CACHE).catch(() => false);
}

/** Let the service worker know the account, before anything asks for it. */
export async function tellServiceWorker(account: string | null): Promise<void> {
  if (typeof caches === "undefined") return;
  const isLatest = nextMark();
  try {
    if ((await markedAccount()) !== (account ?? ""))
      await markEpochForServiceWorker(account, isLatest);
  } catch {
    await removeMark(isLatest);
  }
}

/**
 * Data from a version that stored it without an account. Settings and files
 * shared for an import go to `owner`, the last signed-in user, or are removed
 * when that isn't known. Offline copies are removed: they come back online.
 */
export async function labelStoredData(owner: string | null): Promise<void> {
  labelStoredItems(owner);
  void deleteUnlabelledTours();
  if (typeof caches === "undefined") return;
  const since = accountEpoch();
  try {
    const cache = await caches.open("saved-tours");
    for (const req of await cache.keys())
      if (!new URL(req.url).searchParams.has("account"))
        await cache.delete(req);
    if (accountEpoch() === since) await labelSharedBatches(owner);
  } catch {
    /* Cache Storage unavailable: nothing was stored in it either */
  }
}
