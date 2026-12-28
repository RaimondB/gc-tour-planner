// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { putOldFinds } from "./waiting-finds-store.js";
import { inWalkDb } from "./walk-db.js";
import type { WalkSession } from "./walk-record.js";

/**
 * Durable home of the active walk (FR-T18): written on every intent so a
 * reload, a killed PWA or a phone restart resumes the walk exactly. One record
 * under a fixed key. Every call degrades to a no-op / null without IndexedDB
 * (private mode, jsdom).
 */
const KEY = "active";
/** A walk stored before walks knew their account, until its owner is certain. */
const UNOWNED = "unowned";

/** Older versions kept the walk's unsent finds in the walk itself. */
type StoredWalk = WalkSession & { pendingFinds?: readonly number[] };

/**
 * Store the walk as the active one, with its finds of an older version on the
 * list of its account. Within one write, so none is lost or stored twice.
 */
function putActive(store: IDBObjectStore, stored: StoredWalk): WalkSession {
  const { pendingFinds = [], ...walk } = stored;
  if (walk.userId) putOldFinds(store, walk.userId, pendingFinds);
  store.put(walk, KEY);
  return walk;
}

async function read(key: string): Promise<StoredWalk | null> {
  const stored = await inWalkDb<StoredWalk | undefined>(
    "readonly",
    (s, done) => {
      const req = s.get(key);
      req.onsuccess = () => done(req.result as StoredWalk | undefined);
    },
  );
  return stored?.result ?? null;
}

export async function saveWalk(session: WalkSession): Promise<void> {
  await inWalkDb("readwrite", (s) => void s.put(session, KEY));
}

export async function loadWalk(): Promise<WalkSession | null> {
  const stored = await read(KEY);
  if (!stored) return null;
  if (!stored.userId) {
    // From an older version. Set it aside, where a new walk can't overwrite it.
    await inWalkDb("readwrite", (s) => {
      s.put(stored, UNOWNED);
      s.delete(KEY);
    });
    return null;
  }
  if (!stored.pendingFinds) return stored;
  let walk: WalkSession | null = null;
  await inWalkDb("readwrite", (s) => {
    walk = putActive(s, stored);
  });
  return walk ?? stored;
}

export function loadUnownedWalk(): Promise<WalkSession | null> {
  return read(UNOWNED);
}

/**
 * Make the unowned walk the active one of its account, and return it as stored:
 * its unsent finds are then on the list.
 */
export async function claimWalk(
  walk: WalkSession,
  userId: string,
): Promise<WalkSession> {
  let claimed: WalkSession = { ...walk, userId };
  await inWalkDb("readwrite", (s) => {
    claimed = putActive(s, claimed);
    s.delete(UNOWNED);
  });
  return claimed;
}

export async function clearWalk(): Promise<void> {
  await inWalkDb("readwrite", (s) => void s.delete(KEY));
}
