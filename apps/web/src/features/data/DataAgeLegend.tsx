// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { CACHE_FRESH_DAYS, FRESHNESS_BAND_DAYS } from "@gctp/shared/caches";
import { DATA_AGE_COLORS } from "../map/DataAgeLayer.js";
import { HexLegend } from "../map/HexLegend.js";

const BANDS = [
  { color: DATA_AGE_COLORS.fresh, label: `≤ ${FRESHNESS_BAND_DAYS.fresh} d` },
  { color: DATA_AGE_COLORS.aging, label: `≤ ${FRESHNESS_BAND_DAYS.aging} d` },
  { color: DATA_AGE_COLORS.old, label: `≤ ${FRESHNESS_BAND_DAYS.old} d` },
  { color: DATA_AGE_COLORS["very-old"], label: "older" },
];

/** Key to the data-age overlay (FR-I22). */
export function DataAgeLegend({
  onClose,
  onImport,
}: {
  onClose: () => void;
  onImport: () => void;
}) {
  return (
    <HexLegend title="Data age" bands={BANDS} onClose={onClose}>
      Colour: age of most caches. Number: not updated in {CACHE_FRESH_DAYS}{" "}
      days.{" "}
      <button type="button" className="link-button" onClick={onImport}>
        Import caches
      </button>
    </HexLegend>
  );
}
