// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Do `work` while no other tab does work under the same name; until then it
 * waits. `signal` ends only the waiting. A browser without Web Locks (an old
 * one) doesn't wait: there each tab only keeps to its own turns.
 */
export async function underLock<T>(
  name: string,
  work: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (typeof navigator === "undefined" || !("locks" in navigator))
    return work();
  return navigator.locks.request(name, signal ? { signal } : {}, work);
}
