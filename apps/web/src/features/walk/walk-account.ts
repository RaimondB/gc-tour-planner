// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { MAX_CACHES_BY_IDS } from "@gctp/shared/caches";
import { fetchLiveUserId, listCachesByIds } from "../../lib/api.js";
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
