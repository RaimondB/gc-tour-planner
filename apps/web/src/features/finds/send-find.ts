// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  ApiError,
  fetchLiveUserId,
  markCacheFound,
  unmarkCacheFound,
} from "../../lib/api.js";

/** Longer than a slow phone connection needs; then it counts as no answer. */
export const SEND_LIMIT_MS = 15_000;

/**
 * - `sent`: the server has it.
 * - `gone`: the account no longer has the cache (404), so the find is dropped.
 * - `changed`: the user changed or undid it just before; nothing was sent.
 * - `refused`: it waits, but another find may still go through.
 * - `no-answer`: no connection, or someone else is signed in. All finds wait.
 */
export type SendResult = "sent" | "gone" | "changed" | "refused" | "no-answer";

/**
 * Send a find of `account`, or take it back. The server confirms the account
 * before sending and before giving up, because a 404 only counts for the
 * account that made the find. `beforeSending` says whether it still holds.
 */
export async function sendFind(
  account: string,
  cacheId: number,
  found: boolean,
  beforeSending: () => Promise<boolean>,
): Promise<SendResult> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), SEND_LIMIT_MS);
  const isSignedIn = async () =>
    (await fetchLiveUserId(limit.signal)) === account;
  try {
    if (!(await isSignedIn())) return "no-answer";
    if (!(await beforeSending())) return "changed";
    try {
      await (found ? markCacheFound : unmarkCacheFound)(cacheId, limit.signal);
      return "sent";
    } catch (err) {
      if (!(err instanceof ApiError)) return "no-answer";
      if (err.status === 404)
        return (await isSignedIn()) ? "gone" : "no-answer";
      // Signed out meanwhile, or too many requests: the next one fares no better.
      return err.status === 401 || err.status === 429 ? "no-answer" : "refused";
    }
  } catch {
    return "no-answer";
  } finally {
    clearTimeout(timer);
  }
}
