// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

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
