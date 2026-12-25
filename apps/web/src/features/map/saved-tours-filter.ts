// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { tourDone, type SavedTourFootprint } from "@gctp/shared/tours";
import {
  accountKey,
  readStored,
  writeStored,
} from "../../lib/account-storage.js";

/**
 * Which saved tours the planner map draws (FR-M16): all of them, only the
 * ones still to do, or only the done ones. Done = a recorded walk, or every
 * cache that can still be found is found (ADR-0057) — the same test as the
 * My Tours filter.
 */
export type SavedToursFilter = "all" | "todo" | "done";

const NAME = "saved-tours-filter";

export function readSavedToursFilter(): SavedToursFilter {
  const v = readStored(accountKey(NAME));
  return v === "todo" || v === "done" ? v : "all";
}

export function writeSavedToursFilter(v: SavedToursFilter): void {
  writeStored(accountKey(NAME), v === "all" ? null : v);
}

export function filterFootprints(
  footprints: readonly SavedTourFootprint[],
  filter: SavedToursFilter,
): readonly SavedTourFootprint[] {
  if (filter === "all") return footprints;
  const done = filter === "done";
  return footprints.filter((f) => tourDone(f) === done);
}
