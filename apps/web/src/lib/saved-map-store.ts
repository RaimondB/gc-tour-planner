// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { BoundingBox } from "@gctp/shared/geo";
import { currentAccount } from "./account-storage.js";

/**
 * The maps saved with tours (FR-W9), in the IndexedDB database `gctp-maps`. A
 * database of its own: a new version of `gctp-tours` would wait for as long as
 * an older tab is open.
 *
 * A map is two entries, under `[account, tour, part]`: what the tour panel
 * shows, and the tiles, which are megabytes and only read when they are drawn.
 * They are written in one transaction, so there is never one without the other,
 * and a map that is there stays until the next one is complete.
 */
const DB_NAME = "gctp-maps";
const STORE = "maps";

export interface SavedMapInfo {
  /** ISO time. */
  savedAt: string;
  bytes: number;
  area: BoundingBox;
}
/** Vector tiles by `z/x/y`; an empty one where the map has nothing. */
export type MapTiles = Map<string, ArrayBuffer>;

export type StoreResult = "stored" | "full" | "failed" | "stopped";

const INFO = "info";
const TILES = "tiles";

/** The stored maps of one account, or of one of its tours. */
const entriesOf = (...start: string[]) =>
  // In a key a list comes after every text, so this ends after all of them.
  IDBKeyRange.bound(start, [...start, []]);

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    /** Not remembered: the next one tries again. */
    const failed = () => {
      dbPromise = null;
      resolve(null);
    };
    if (typeof indexedDB === "undefined") return resolve(null);
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE))
          req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => {
        const db = req.result;
        // The browser may close it while the app is in the background.
        db.onclose = () => {
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = failed;
    } catch {
      failed();
    }
  });
  return dbPromise;
}

async function read<T>(
  ask: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = ask(db.transaction(STORE).objectStore(STORE));
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Resolves once it is really on the device, or not. */
async function write(
  change: (store: IDBObjectStore) => void,
): Promise<"stored" | "full" | "failed"> {
  const db = await openDb();
  if (!db) return "failed";
  return new Promise((resolve) => {
    const isFull = (error: unknown) =>
      (error as DOMException | null)?.name === "QuotaExceededError";
    let tx: IDBTransaction | undefined;
    try {
      tx = db.transaction(STORE, "readwrite");
      tx.oncomplete = () => resolve("stored");
      tx.onabort = () => resolve(isFull(tx?.error) ? "full" : "failed");
      change(tx.objectStore(STORE));
    } catch (error) {
      resolve(isFull(error) ? "full" : "failed");
      // Without this, what was written before the error would stay.
      tx?.abort();
    }
  });
}

/** The maps being downloaded in this page, each with whose map it is. */
const downloads = new Map<AbortController, [account: string, tour: string]>();

/**
 * Whatever removes this tour's map also stops its download: call this at the
 * start of one, and the returned function at the end. Pass the signal on to
 * `storeMap`.
 */
export function stopWhenRemoved(
  account: string,
  tourId: string,
  download: AbortController,
): () => void {
  downloads.set(download, [account, tourId]);
  return () => void downloads.delete(download);
}

/**
 * Remove the maps of everyone, one account or one tour, whoever asks for it and
 * why, and those still on their way. One that is being stored right now is
 * written first and then removed. False when they are still there.
 */
async function remove(...start: string[]): Promise<boolean> {
  for (const [download, owner] of downloads)
    if (start.every((part, i) => owner[i] === part)) download.abort();
  return (await write((s) => s.delete(entriesOf(...start)))) === "stored";
}

/**
 * Store a complete map, in place of the tour's previous one. Nothing is stored
 * once `signal` has stopped its download.
 */
export async function storeMap(
  account: string,
  tourId: string,
  info: SavedMapInfo,
  tiles: MapTiles,
  signal: AbortSignal,
): Promise<StoreResult> {
  if (signal.aborted) return "stopped";
  return write((store) => {
    store.put(info, [account, tourId, INFO]);
    store.put(tiles, [account, tourId, TILES]);
  });
}

/** What is known of the tour's saved map; null when there is none. */
export async function readMapInfo(
  tourId: string,
): Promise<SavedMapInfo | null> {
  const account = currentAccount();
  if (account === null) return null;
  return read<SavedMapInfo>((s) => s.get([account, tourId, INFO]));
}

export async function readMapTiles(tourId: string): Promise<MapTiles | null> {
  const account = currentAccount();
  if (account === null) return null;
  return read<MapTiles>((s) => s.get([account, tourId, TILES]));
}

/** The tours of an account that have a saved map. */
export async function toursWithMap(account: string): Promise<string[]> {
  const keys = await read((s) => s.getAllKeys(entriesOf(account)));
  return [...new Set((keys ?? []).map((key) => (key as string[])[1]!))];
}

/** False when it is still there. */
export function deleteMap(account: string, tourId: string): Promise<boolean> {
  return remove(account, tourId);
}

/** The signed-in account's tour is gone, and its map with it. */
export async function deleteMapOfDeletedTour(tourId: string): Promise<void> {
  const account = currentAccount();
  if (account !== null) await remove(account, tourId);
}

export async function deleteMapsOf(account: string): Promise<void> {
  await remove(account);
}

/** Like the stored tours, a map doesn't outlive the session of its account. */
export async function deleteAllMaps(): Promise<void> {
  await remove();
}
