// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { inWalkDb } from "./walk-db.js";

/**
 * Found and unfound marks that still have to be sent, per account (FR-W8). They
 * outlive a reload and a sign-out. One record per cache, under
 * `["find", account, cacheId]`; older versions stored `true` there, for a find.
 * Each change is one transaction, so two tabs can't undo each other's work.
 */
export interface WaitingFind {
  found: boolean;
  /** Sending was tried: the server may have it, whatever the app heard. */
  tried: boolean;
  /** When it was made. A later change of the same cache has a later one. */
  at: number;
}

const FIND = "find";
const keyOf = (account: string, cacheId: number) => [FIND, account, cacheId];
/** An array sorts after every number, so this spans all of the account's finds. */
const allOf = (account: string) =>
  IDBKeyRange.bound([FIND, account], [FIND, account, []]);

const read = (stored: unknown): WaitingFind | undefined =>
  stored === true
    ? { found: true, tried: true, at: 0 }
    : (stored as WaitingFind | undefined);

/**
 * What waits after a tap. Undoing a change that was never sent leaves nothing
 * to send; one that may have arrived has to be undone on the server too.
 */
export function nextWaitingFind(
  waiting: WaitingFind | undefined,
  found: boolean,
): WaitingFind | undefined {
  if (waiting?.found === found) return waiting;
  if (waiting && !waiting.tried) return undefined;
  return {
    found,
    tried: waiting !== undefined,
    at: Math.max(Date.now(), (waiting?.at ?? 0) + 1),
  };
}

/** Null when the store can't be read. */
export async function loadWaitingFinds(
  account: string,
): Promise<Map<number, WaitingFind> | null> {
  const loaded = await inWalkDb<Map<number, WaitingFind>>(
    "readonly",
    (store, done) => {
      const keys = store.getAllKeys(allOf(account));
      const values = store.getAll(allOf(account));
      values.onsuccess = () =>
        done(
          new Map(
            keys.result.map((k, i) => [
              (k as [string, string, number])[2],
              read(values.result[i])!,
            ]),
          ),
        );
    },
  );
  return loaded?.result ?? null;
}

/** Change one record in one transaction. False when it couldn't be stored. */
async function update(
  account: string,
  cacheId: number,
  change: (waiting: WaitingFind | undefined) => WaitingFind | undefined,
): Promise<boolean> {
  const key = keyOf(account, cacheId);
  const stored = await inWalkDb<true>("readwrite", (store, done) => {
    const req = store.get(key);
    req.onsuccess = () => {
      const next = change(read(req.result));
      if (next) store.put(next, key);
      else store.delete(key);
      done(true);
    };
  });
  return stored !== null;
}

/** Store a tap. False when this device can't store it. */
export function storeFind(
  account: string,
  cacheId: number,
  found: boolean,
): Promise<boolean> {
  return update(account, cacheId, (w) => nextWaitingFind(w, found));
}

/** About to send this change. False when it was changed or undone meanwhile. */
export async function markFindTried(
  account: string,
  cacheId: number,
  at: number,
): Promise<boolean> {
  let same = false;
  await update(account, cacheId, (w) => {
    same = w?.at === at;
    return same ? { ...w!, tried: true } : w;
  });
  return same;
}

/** This change was sent. A change made after it stays, to be sent as well. */
export async function removeSentFind(
  account: string,
  cacheId: number,
  at: number,
): Promise<void> {
  await update(account, cacheId, (w) => (w?.at === at ? undefined : w));
}

export async function removeWaitingFindsOf(account: string): Promise<void> {
  await inWalkDb("readwrite", (store) => {
    store.delete(allOf(account));
  });
}

/** For a write that also changes something else: finds of an older version. */
export function putOldFinds(
  store: IDBObjectStore,
  account: string,
  cacheIds: readonly number[],
): void {
  for (const id of cacheIds) store.put(true, keyOf(account, id));
}
