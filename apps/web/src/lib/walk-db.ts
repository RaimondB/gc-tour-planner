// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * The IndexedDB database `gctp-walk`: the ad-hoc walk (`walk-store.ts`) and the
 * finds that wait to be sent (`waiting-finds-store.ts`). They share it because
 * a stored walk of an older version hands over its finds in one write.
 */
const DB_NAME = "gctp-walk";
const STORE = "session";

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) {
          req.result.createObjectStore(STORE);
        }
      };
      req.onsuccess = () => {
        // The browser may close it while the app is in the background.
        req.result.onclose = () => {
          dbPromise = null;
        };
        resolve(req.result);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

/**
 * One transaction. `work` gives its result to `done`, and what it wrote is
 * stored when this resolves. Null when that failed, or without a usable
 * IndexedDB (private mode, jsdom).
 */
export async function inWalkDb<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore, done: (result: T) => void) => void,
): Promise<{ result: T } | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      let outcome: { result: T } | null = null;
      tx.oncomplete = () => resolve(outcome);
      tx.onerror = tx.onabort = () => resolve(null);
      work(tx.objectStore(STORE), (result) => {
        outcome = { result };
      });
    } catch {
      resolve(null);
    }
  });
}
