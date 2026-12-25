// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { MAX_CACHES_BY_IDS } from "@gctp/shared/caches";
import {
  ApiError,
  fetchLiveUserId,
  listCachesByIds,
  markCacheFound,
} from "../../lib/api.js";
import type { WalkSession } from "./walk-session.js";

/** Certain, from the server itself, that `userId` is the one signed in. */
async function isSignedIn(userId: string): Promise<boolean> {
  try {
    return (await fetchLiveUserId()) === userId;
  } catch {
    return false;
  }
}

/**
 * Send a find logged by `userId`. True when it is done with: sent, or the
 * account no longer has the cache (404) so it can never succeed. False when it
 * has to wait. The server confirms the account before sending and before giving
 * up, because a 404 only counts for the account that logged the find.
 */
export async function sendFind(
  userId: string,
  cacheId: number,
): Promise<boolean> {
  if (!(await isSignedIn(userId))) return false;
  try {
    await markCacheFound(cacheId);
    return true;
  } catch (err) {
    return (
      err instanceof ApiError &&
      err.status === 404 &&
      (await isSignedIn(userId))
    );
  }
}

/**
 * Is this walk, stored without an account, certainly of `userId`? Cache ids
 * belong to one account and the server returns only the user's own, so having
 * any of the walk's caches proves it.
 */
export async function isWalkOf(
  userId: string,
  walk: WalkSession,
): Promise<boolean> {
  const ids = Object.keys(walk.knownStops).map(Number);
  if (ids.length === 0 || !(await isSignedIn(userId))) return false;
  try {
    const { caches } = await listCachesByIds(ids.slice(0, MAX_CACHES_BY_IDS));
    return caches.length > 0 && (await isSignedIn(userId));
  } catch {
    return false;
  }
}
