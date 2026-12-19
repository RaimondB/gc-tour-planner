// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { UnavailableTourCache } from "@gctp/shared/tours";

const caches = (n: number) => (n === 1 ? "1 cache" : `${n} caches`);

/**
 * "2 caches archived, 1 gone" — the tour's caches that are gone for good
 * (ADR-0056); null when there are none. "Gone" = no longer in the user's data.
 */
export function deadCachesLabel(
  unavailable: readonly UnavailableTourCache[] = [],
): string | null {
  const archived = unavailable.filter((u) => u.status === "archived").length;
  const missing = unavailable.filter((u) => u.status === "missing").length;
  if (archived && missing)
    return `${caches(archived)} archived, ${missing} gone`;
  if (archived) return `${caches(archived)} archived`;
  if (missing) return `${caches(missing)} gone from your data`;
  return null;
}

/** "1 cache disabled" — temporarily unavailable; null when none. */
export function disabledCachesLabel(
  unavailable: readonly UnavailableTourCache[] = [],
): string | null {
  const n = unavailable.filter((u) => u.status === "disabled").length;
  return n ? `${caches(n)} temporarily disabled` : null;
}

/** id → status, for marking stops and popups. */
export function unavailableById(
  unavailable: readonly UnavailableTourCache[] = [],
): Map<number, UnavailableTourCache["status"]> {
  return new Map(unavailable.map((u) => [u.id, u.status]));
}
