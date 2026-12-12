// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { FULL_RATING_RANGE } from "@gctp/shared/caches";
import type { RouteProfileSettings } from "@gctp/shared/route-profiles";

/**
 * The profile's active cache filters as short labels, for the one-line
 * summary under the planner's quick tweaks (ADR-0046 §2): a filter that is
 * on can never be invisible. Only what deviates from "everything" is listed.
 */
export function filterSummary(p: RouteProfileSettings): string[] {
  const f = p.filters;
  const out: string[] = [];
  if (f.types.length > 0) {
    out.push(
      f.types.length <= 2
        ? f.types.join(", ")
        : `${f.types.length} cache types`,
    );
  }
  if (f.multiSubtype !== "all") out.push(`Multis: ${f.multiSubtype}`);
  const range = (label: string, r: { min: number; max: number }) => {
    if (r.min === FULL_RATING_RANGE.min && r.max === FULL_RATING_RANGE.max)
      return;
    if (r.min === FULL_RATING_RANGE.min) out.push(`${label} ≤ ${r.max}`);
    else if (r.max === FULL_RATING_RANGE.max) out.push(`${label} ≥ ${r.min}`);
    else out.push(`${label} ${r.min}–${r.max}`);
  };
  range("D", f.difficulty);
  range("T", f.terrain);
  if (f.excludeFound) out.push("Finds hidden");
  if (f.includeDisabled) out.push("Disabled shown");
  if (f.hideToolCaches) out.push("No tool caches");
  if (f.solvedMysteriesOnly) out.push("Solved mysteries only");
  if (f.contexts.length > 0) out.push(`Landuse: ${f.contexts.join(", ")}`);
  if (!f.excludeSavedTourCaches) out.push("Includes caches of saved tours");
  return out;
}
