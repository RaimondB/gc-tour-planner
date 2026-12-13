// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { DENSITY_COLORS } from "./DensityLayer.js";
import { HexLegend } from "./HexLegend.js";

const BANDS = [
  { color: DENSITY_COLORS["5-9"], label: "5–9" },
  { color: DENSITY_COLORS["10-19"], label: "10–19" },
  { color: DENSITY_COLORS["20-39"], label: "20–39" },
  { color: DENSITY_COLORS["40+"], label: "40+" },
];

/** Key to the cache-density overlay (FR-M17). */
export function DensityLegend({
  excludesSavedTours,
  onClose,
}: {
  /** Whether saved-tour caches are left out (the discovery setting). */
  excludesSavedTours: boolean;
  onClose: () => void;
}) {
  return (
    <HexLegend title="Cache density" bands={BANDS} onClose={onClose}>
      Caches a short walk reaches (within about 1 km), with your filters; found
      {excludesSavedTours ? " and saved-tour" : ""} caches left out.
    </HexLegend>
  );
}
