// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { EPOCH_CACHE, markEpochForServiceWorker } from "./account-epoch.js";
import { SHARED_CACHE } from "./shared-files.js";
import { pruneCachedTours } from "./tour-cache.js";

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
}

/** The service worker's runtime caches with answers for the signed-in account. */
export const ACCOUNT_CACHES = ["auth-me", "saved-tours"] as const;

/**
 * Drop the offline copies of the account's data. Called at every change of
 * account, before the next one becomes visible. Unsent finds and the walk
 * (`gctp-walk`) stay: they carry their own account (FR-W6).
 */
export async function clearAccountCopies(): Promise<void> {
  // Not awaited: the opened tour is reset by now and later writes come after
  // this one, so nothing depends on a slow IndexedDB.
  void pruneCachedTours([]);
  if (typeof caches === "undefined") return;
  // The mark goes first: an answer still on its way isn't stored after this.
  // Without room for a new mark the old one must go, which is a change too.
  await markEpochForServiceWorker().catch(() =>
    caches.delete(EPOCH_CACHE).catch(() => false),
  );
  await Promise.all(
    ACCOUNT_CACHES.map((name) => caches.delete(name).catch(() => false)),
  );
}

/**
 * The account whose settings this browser holds: its id only. It outlives a
 * sign-out, so that the same person finds the planner as they left it.
 */
const OWNER_KEY = "gctp:settings-owner";

/** Preferences of this device, not of an account. Everything else is cleared. */
const DEVICE_KEYS = new Set([
  "gctp:location-enabled",
  "gctp:map-overlay",
  "gctp:mapdebug",
  "gctp:reticle-hint-seen",
  "gctp:show-data-age",
  "gctp:ui:sheet-snap",
]);

function accountKeys(): string[] {
  return Object.keys(localStorage).filter(
    (k) =>
      k.startsWith("gctp:") &&
      !DEVICE_KEYS.has(k) &&
      k !== OWNER_KEY &&
      !k.startsWith("gctp:auth:"),
  );
}

/** The recorded owner; null when there is none. */
export function settingsOwner(): string | null {
  try {
    return localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
}

export function setSettingsOwner(userId: string): void {
  try {
    localStorage.setItem(OWNER_KEY, userId);
  } catch {
    /* storage unavailable: no settings are kept either */
  }
}

/** Was the planner used in this browser? It stores its settings on opening. */
export function hasAccountSettings(): boolean {
  try {
    return ["gctp:planner-settings", "gctp:search"].some(
      (k) => localStorage.getItem(k) !== null,
    );
  } catch {
    return false;
  }
}

/**
 * Remove the settings of another account: the planner's (search centre,
 * profile, drawn area, route edits) and the files staged for an import or a
 * download.
 */
export async function clearAccountSettings(): Promise<void> {
  try {
    for (const key of accountKeys()) localStorage.removeItem(key);
  } catch {
    /* storage unavailable: nothing stored then */
  }
  if (typeof caches === "undefined") return;
  await Promise.all(
    [SHARED_CACHE, "gpx-downloads"].map((name) => caches.delete(name)),
  ).catch(() => {});
}
