// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { UnavailableTourCache } from "@gctp/shared/tours";

const caches = (n: number) => (n === 1 ? "1 cache" : `${n} caches`);

/**
 * "2 caches archived, 1 probably archived, 1 gone" — the tour's caches that
 * are gone for good (ADR-0056) or probably so (newer pocket queries of their
 * area leave them out, ADR-0058); null when there are none. "Gone" = no longer
 * in the user's data.
 */
export function deadCachesLabel(
  unavailable: readonly UnavailableTourCache[] = [],
): string | null {
  const count = (s: UnavailableTourCache["status"]) =>
    unavailable.filter((u) => u.status === s).length;
  const archived = count("archived");
  const probably = count("probably-archived");
  const missing = count("missing");
  if (!archived && !probably && missing)
    return `${caches(missing)} gone from your data`;
  const parts: string[] = [];
  if (archived) parts.push(`${caches(archived)} archived`);
  if (probably)
    parts.push(
      parts.length
        ? `${probably} probably archived`
        : `${caches(probably)} probably archived`,
    );
  if (missing) parts.push(`${missing} gone`);
  return parts.length ? parts.join(", ") : null;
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
