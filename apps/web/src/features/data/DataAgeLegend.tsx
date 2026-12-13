// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { X } from "lucide-react";
import {
  CACHE_FRESH_DAYS,
  FRESHNESS_BAND_DAYS,
  type FreshnessBand,
} from "@gctp/shared/caches";
import { DATA_AGE_COLORS } from "../map/DataAgeLayer.js";

const BANDS: { band: FreshnessBand; label: string }[] = [
  { band: "fresh", label: `≤ ${FRESHNESS_BAND_DAYS.fresh} d` },
  { band: "aging", label: `≤ ${FRESHNESS_BAND_DAYS.aging} d` },
  { band: "old", label: `≤ ${FRESHNESS_BAND_DAYS.old} d` },
  { band: "very-old", label: `older` },
];

/** Key to the data-age overlay (FR-I22), shown while it is on. */
export function DataAgeLegend({
  onClose,
  onImport,
}: {
  onClose: () => void;
  onImport: () => void;
}) {
  return (
    <section className="data-age-legend" aria-label="Data age">
      <header className="data-age-legend__head">
        <strong>Data age</strong>
        <button
          type="button"
          className="data-age-legend__close"
          onClick={onClose}
          aria-label="Hide data age"
        >
          <X size={14} aria-hidden="true" />
        </button>
      </header>
      <ul className="data-age-legend__bands">
        {BANDS.map(({ band, label }) => (
          <li key={band}>
            <span
              className="data-age-legend__swatch"
              style={{ background: DATA_AGE_COLORS[band] }}
              aria-hidden="true"
            />
            {label}
          </li>
        ))}
      </ul>
      <p className="data-age-legend__note">
        Colour: age of most caches. Number: not updated in {CACHE_FRESH_DAYS}{" "}
        days.{" "}
        <button type="button" className="link-button" onClick={onImport}>
          Import caches
        </button>
      </p>
    </section>
  );
}
