// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { SavedTourFootprint } from "@gctp/shared/tours";

/**
 * Which saved tours the planner map draws (FR-M16): all of them, only the
 * ones not walked yet, or only the walked ones. "Walked" means at least one
 * imported walk (FR-A2) — the same test as the My Tours filter.
 */
export type SavedToursFilter = "all" | "not-walked" | "walked";

const KEY = "gctp:saved-tours-filter";

export function readSavedToursFilter(): SavedToursFilter {
  try {
    const v = globalThis.localStorage?.getItem(KEY);
    if (v === "not-walked" || v === "walked") return v;
  } catch {
    // Storage unavailable: fall through to the default.
  }
  return "all";
}

export function writeSavedToursFilter(v: SavedToursFilter): void {
  try {
    if (v === "all") globalThis.localStorage?.removeItem(KEY);
    else globalThis.localStorage?.setItem(KEY, v);
  } catch {
    // Private mode / storage full: the choice just won't be remembered.
  }
}

export function filterFootprints(
  footprints: readonly SavedTourFootprint[],
  filter: SavedToursFilter,
): readonly SavedTourFootprint[] {
  if (filter === "all") return footprints;
  const walked = filter === "walked";
  return footprints.filter((f) => f.walkCount > 0 === walked);
}
