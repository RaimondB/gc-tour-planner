// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  EPOCH_CACHE,
  markEpochForServiceWorker,
  markedAccount,
} from "./account-epoch.js";
import { labelStoredItems, removeForAllAccounts } from "./account-storage.js";
import { labelSharedBatches } from "./shared-files.js";
import { deleteUnlabelledTours, pruneCachedTours } from "./tour-cache.js";

/** IndexedDB databases this app creates (offline saved tours, the active walk). */
export const LOCAL_DATABASES = ["gctp-tours", "gctp-walk"] as const;

/**
 * Remove everything GCTP keeps on this device for the signed-in user (FR-P15:
 * after deleting the account nothing of it should remain here either):
 * offline tour snapshots, the active walk, preferences and the cached user in
 * local/session storage, and runtime HTTP caches. The service worker's
 * precached app shell stays — it holds no personal data.
 */
export async function wipeLocalData(): Promise<void> {
  try {
    localStorage.clear();
    sessionStorage.clear();
  } catch {
    /* storage unavailable (private mode) — nothing stored then */
  }
  if (typeof indexedDB !== "undefined") {
    const listed =
      typeof indexedDB.databases === "function"
        ? await indexedDB.databases().catch(() => [])
        : [];
    const names = new Set<string>([
      ...LOCAL_DATABASES,
      ...listed.map((d) => d.name ?? "").filter((n) => n.startsWith("gctp")),
    ]);
    await Promise.all(
      [...names].map(
        (name) =>
          new Promise<void>((resolve) => {
            const req = indexedDB.deleteDatabase(name);
            req.onsuccess = req.onerror = req.onblocked = () => resolve();
          }),
      ),
    );
  }
  if (typeof caches !== "undefined") {
    const keys = await caches.keys().catch(() => []);
    await Promise.all(
      keys
        .filter((k) => !k.startsWith("workbox-precache"))
        .map((k) => caches.delete(k)),
    );
  }
  await clearCacheTimes();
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
  // The mark goes first: an answer still on its way isn't stored after this.
  // Without room for a new mark the old one must go, which is a change too.
  await markEpochForServiceWorker(null).catch(removeMark);
  await Promise.all(
    [...ACCOUNT_CACHES, "gpx-downloads"].map((name) =>
      caches.delete(name).catch(() => false),
    ),
  );
  void clearCacheTimes();
}

const removeMark = () => caches.delete(EPOCH_CACHE).catch(() => false);

/** Let the service worker know the account, before anything asks for it. */
export async function tellServiceWorker(account: string | null): Promise<void> {
  if (typeof caches === "undefined") return;
  try {
    if ((await markedAccount()) !== (account ?? ""))
      await markEpochForServiceWorker(account);
  } catch {
    await removeMark();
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
  try {
    const cache = await caches.open("saved-tours");
    for (const req of await cache.keys())
      if (!new URL(req.url).searchParams.has("account"))
        await cache.delete(req);
    await labelSharedBatches(owner);
  } catch {
    /* Cache Storage unavailable: nothing was stored in it either */
  }
}
