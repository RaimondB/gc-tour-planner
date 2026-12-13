// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/** The hexagon overlay on the planner map — one at a time (ADR-0050). */
export type MapOverlay = "none" | "data-age" | "density";

const KEY = "gctp:map-overlay";
/** The data-age switch's key before the density overlay joined it. */
const LEGACY_DATA_AGE_KEY = "gctp:show-data-age";

export function readMapOverlay(): MapOverlay {
  try {
    const v = globalThis.localStorage?.getItem(KEY);
    if (v === "data-age" || v === "density" || v === "none") return v;
    return globalThis.localStorage?.getItem(LEGACY_DATA_AGE_KEY) === "1"
      ? "data-age"
      : "none";
  } catch {
    return "none";
  }
}

export function writeMapOverlay(v: MapOverlay): void {
  try {
    globalThis.localStorage?.setItem(KEY, v);
    globalThis.localStorage?.removeItem(LEGACY_DATA_AGE_KEY);
  } catch {
    // Private mode / storage full: the choice just won't be remembered.
  }
}
