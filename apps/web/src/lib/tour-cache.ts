// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { tourWithFinds, type SavedTourDetail } from "@gctp/shared/tours";
import { currentAccount } from "./account-storage.js";

/**
 * Durable offline store for opened saved tours (FR-W3). A `SavedTourDetail`
 * carries everything needed to render a tour offline (route, pins, parking,
 * totals, snapshot flag), so mirroring it here lets the planner resume / switch
 * tours instantly offline — independent of the service-worker HTTP cache, which
 * is a best-effort revalidation layer, not the source of truth.
 *
 * A hand-rolled ~native wrapper rather than a dependency (idb/Dexie): the
 * surface is tiny, and the repo keeps its dep set lean (GPLv3-compat review).
 * Every call degrades to a no-op / null when IndexedDB is unavailable (private
 * mode, old browsers, jsdom) so callers never need to guard.
 */
const DB_NAME = "gctp-tours";
const DB_VERSION = 1;
const STORE = "tours";

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          // keyPath "id" — see `StoredTour`.
          db.createObjectStore(STORE, { keyPath: "id" });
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

/** Run `fn` inside a transaction, resolving its IDBRequest. Null-safe. */
async function withStore<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** What is stored: the tour under the id of its account and its own. */
interface StoredTour {
  id: string;
  detail: SavedTourDetail;
}
const storedId = (account: string, tourId: string) => `${account}/${tourId}`;

/** Mirror a freshly-fetched tour so it renders offline later. Best-effort. */
export async function cacheTourDetail(detail: SavedTourDetail): Promise<void> {
  const account = currentAccount();
  if (account === null) return;
  const tour: StoredTour = { id: storedId(account, detail.id), detail };
  await withStore("readwrite", (s) => s.put(tour));
}

/** Read a cached tour for instant offline render. Null if absent/unavailable. */
export async function readCachedTourDetail(
  id: string,
): Promise<SavedTourDetail | null> {
  const account = currentAccount();
  if (account === null) return null;
  const raw = await withStore<StoredTour>("readonly", (s) =>
    s.get(storedId(account, id)),
  );
  return raw?.detail ?? null;
}

/**
 * Finds that reached the server, also in the account's stored tours: opened
 * offline later, they show them too. All finds at once: tours are large.
 */
export async function storeFindsInTours(
  account: string,
  finds: ReadonlyMap<number, boolean>,
): Promise<void> {
  const db = await openDb();
  const ids = await withStore<IDBValidKey[]>("readonly", (s) => s.getAllKeys());
  if (!db || !ids) return;
  for (const id of ids.map(String)) {
    if (!id.startsWith(storedId(account, ""))) continue;
    await new Promise<void>((resolve) => {
      try {
        // One transaction: a newer copy stored meanwhile isn't overwritten.
        const tx = db.transaction(STORE, "readwrite");
        tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
        const store = tx.objectStore(STORE);
        const req = store.get(id) as IDBRequest<StoredTour | undefined>;
        req.onsuccess = () => {
          const tour = req.result;
          if (!tour) return;
          const detail = tourWithFinds(tour.detail, finds);
          if (detail !== tour.detail) store.put({ id, detail });
        };
      } catch {
        resolve();
      }
    });
  }
}

async function deleteStored(which: (id: string) => boolean): Promise<void> {
  const ids = await withStore<IDBValidKey[]>("readonly", (s) => s.getAllKeys());
  await Promise.all(
    (ids ?? [])
      .map(String)
      .filter(which)
      .map((id) => withStore("readwrite", (s) => s.delete(id))),
  );
}

/**
 * Keep only the signed-in account's tours whose ids are in `keepIds`, evicting
 * the rest — used after a My Tours refresh (deleted tours) and when the account
 * ends (`keepIds = []`), so a cached tour never outlives its account's session.
 */
export async function pruneCachedTours(
  keepIds: readonly string[],
): Promise<void> {
  const account = currentAccount();
  const keep = new Set(
    account === null ? [] : keepIds.map((id) => storedId(account, id)),
  );
  await deleteStored((id) => !keep.has(id));
}

/** The account's tours that were made from a walk; returns their ids. */
export async function deleteAdhocTours(account: string): Promise<string[]> {
  const stored = await withStore<IDBValidKey[]>("readonly", (s) =>
    s.getAllKeys(),
  );
  const adhoc: string[] = [];
  // One at a time: tours are large.
  for (const id of (stored ?? []).map(String)) {
    if (!id.startsWith(storedId(account, ""))) continue;
    const tour = await withStore<StoredTour>("readonly", (s) => s.get(id));
    if (tour?.detail.origin === "adhoc") adhoc.push(id);
  }
  await deleteStored((id) => adhoc.includes(id));
  return adhoc.map((id) => id.slice(storedId(account, "").length));
}

/** The tours of one account. */
export async function deleteToursOf(account: string): Promise<void> {
  await deleteStored((id) => id.startsWith(storedId(account, "")));
}

/** Tours stored before they carried their account; they come back online. */
export async function deleteUnlabelledTours(): Promise<void> {
  await deleteStored((id) => !id.includes("/"));
}
