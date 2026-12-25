// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  accountKey,
  readStored,
  writeStored,
} from "../../lib/account-storage.js";

/** The hexagon overlay on the planner map — one at a time (ADR-0050). */
export type MapOverlay = "none" | "data-age" | "density";

const NAME = "map-overlay";
/** The data-age switch's name before the density overlay joined it. */
const LEGACY_DATA_AGE = "show-data-age";

export function readMapOverlay(): MapOverlay {
  const v = readStored(accountKey(NAME));
  if (v === "data-age" || v === "density" || v === "none") return v;
  return readStored(accountKey(LEGACY_DATA_AGE)) === "1" ? "data-age" : "none";
}

export function writeMapOverlay(v: MapOverlay): void {
  writeStored(accountKey(NAME), v);
  writeStored(accountKey(LEGACY_DATA_AGE), null);
}
