// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { WalkSession } from "./walk-session.js";

/**
 * Durable home of the active walk (FR-T18): written on every intent so a
 * reload, a killed PWA or a phone restart resumes the walk exactly. A separate
 * IndexedDB database from the tour cache; one record under a fixed key. Every
 * call degrades to a no-op / null without IndexedDB (private mode, jsdom).
 */
const DB_NAME = "gctp-walk";
const STORE = "session";
const KEY = "active";
/** A walk stored before walks knew their account, until its owner is certain. */
const UNOWNED = "unowned";
/** Finds of ended walks, one record per find: `["find", userId, cacheId]`. */
const FIND = "find";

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
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function run<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise<T | null>((resolve) => {
    try {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveWalk(session: WalkSession): Promise<void> {
  await run("readwrite", (s) => s.put(session, KEY));
}

export async function loadWalk(): Promise<WalkSession | null> {
  const walk = await run<WalkSession>("readonly", (s) => s.get(KEY));
  if (!walk || walk.userId) return walk ?? null;
  // From an older version. Set it aside, where a new walk can't overwrite it.
  await run("readwrite", (s) => {
    s.put(walk, UNOWNED);
    return s.delete(KEY);
  });
  return null;
}

export async function loadUnownedWalk(): Promise<WalkSession | null> {
  return (await run<WalkSession>("readonly", (s) => s.get(UNOWNED))) ?? null;
}

/** Make the unowned walk, now with its account, the active one. */
export async function claimWalk(walk: WalkSession): Promise<void> {
  await run("readwrite", (s) => {
    s.put(walk, KEY);
    return s.delete(UNOWNED);
  });
}

/**
 * End the walk, keeping the finds the server doesn't have yet for the account
 * that made them. One transaction: when the app is closed right then, either
 * the walk is still there with its finds, or it is gone and they are kept.
 */
export async function clearWalk(unsent?: {
  userId: string;
  cacheIds: readonly number[];
}): Promise<void> {
  await run("readwrite", (s) => {
    for (const id of unsent?.cacheIds ?? [])
      s.put(true, [FIND, unsent!.userId, id]);
    return s.delete(KEY);
  });
}

export async function loadUnsentFinds(userId: string): Promise<number[]> {
  const keys = await run("readonly", (s) =>
    // An array sorts after every number, so this spans all of the user's finds.
    s.getAllKeys(IDBKeyRange.bound([FIND, userId], [FIND, userId, []])),
  );
  return (keys ?? []).map((k) => (k as [string, string, number])[2]);
}

export async function removeUnsentFind(
  userId: string,
  cacheId: number,
): Promise<void> {
  await run("readwrite", (s) => s.delete([FIND, userId, cacheId]));
}
