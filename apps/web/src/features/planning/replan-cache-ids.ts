// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { PlanResult } from "@gctp/shared/tours";

/**
 * The candidate set a plan was made from: the caches it routed plus the ones it
 * dropped. Replanning this set with the current settings reproduces "plan this
 * cluster again" when the discovered cluster itself is gone — an opened saved
 * tour (FR-P2.4) or a reload, since discovered clusters are session-only.
 */
export function replanCacheIds(plan: PlanResult): number[] {
  return [...new Set([...plan.orderedCacheIds, ...plan.droppedCacheIds])];
}
