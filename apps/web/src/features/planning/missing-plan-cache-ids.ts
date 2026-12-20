// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { PlanResult } from "@gctp/shared/tours";

/**
 * The plan's stops and skipped caches that the map doesn't have yet, sorted
 * (a stable query key). A plan can hold caches outside the search circle or
 * its filters — a replanned tour's skipped caches, Adventure Lab stages added
 * to complete an adventure — and the route and markers can only draw caches
 * they know.
 */
export function missingPlanCacheIds(
  plan: Pick<PlanResult, "orderedCacheIds" | "droppedCacheIds"> | null,
  known: ReadonlySet<number>,
): number[] {
  if (!plan) return [];
  const ids = new Set([...plan.orderedCacheIds, ...plan.droppedCacheIds]);
  return [...ids].filter((id) => !known.has(id)).sort((a, b) => a - b);
}
