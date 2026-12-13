// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX } from "react";
import type { AdventureLabCoverage } from "@gctp/shared/adventure-labs";
import {
  ageDays,
  CACHE_FRESH_DAYS,
  cachesStale,
  labsStale,
  type CacheFreshness,
} from "./freshness.js";

/**
 * Stale data in the area being planned (FR-I22, ADR-0049): an amber note with
 * the way to update. Renders nothing when the data is fresh or unknown.
 */
export function FreshnessNotice({
  caches,
  labs,
  areaLabel,
  labSyncRunning,
  onUpdateCaches,
  onUpdateLabs,
  onShowDataAge,
}: {
  caches: CacheFreshness | null;
  /** Null when Adventure Labs aren't part of the search. */
  labs: AdventureLabCoverage | null | undefined;
  /** "here", "in this cluster", "in your area". */
  areaLabel: string;
  labSyncRunning: boolean;
  onUpdateCaches: () => void;
  onUpdateLabs: () => void;
  /** Turn on the data-age map overlay; omitted while it is already on. */
  onShowDataAge?: () => void;
}): JSX.Element | null {
  const showCaches = cachesStale(caches);
  const showLabs = labsStale(labs);
  if (!showCaches && !showLabs) return null;
  return (
    <div
      className="freshness-notice"
      role="note"
      aria-label="Data may be out of date"
    >
      {showCaches && caches && (
        <p>
          Cache data {areaLabel} is up to {caches.oldestDays} days old (
          {caches.stale} of {caches.total} not updated in {CACHE_FRESH_DAYS}{" "}
          days).{" "}
          <button
            type="button"
            className="link-button"
            onClick={onUpdateCaches}
          >
            Update
          </button>
          {onShowDataAge && (
            <>
              {" · "}
              <button
                type="button"
                className="link-button"
                onClick={onShowDataAge}
              >
                Show where on the map
              </button>
            </>
          )}
        </p>
      )}
      {showLabs && labs && (
        <p>
          {labsText(labs, areaLabel, new Date())}{" "}
          <button
            type="button"
            className="link-button"
            onClick={onUpdateLabs}
            disabled={labSyncRunning}
          >
            {labSyncRunning ? "Updating…" : "Update Adventure Labs"}
          </button>
        </p>
      )}
    </div>
  );
}

/** "Adventure Labs here haven't been updated yet." and friends. */
export function labsText(
  labs: AdventureLabCoverage,
  areaLabel: string,
  now: Date,
): string {
  if (!labs.lastSyncedAt)
    return `Adventure Labs ${areaLabel} haven't been updated yet.`;
  const days = ageDays(labs.lastSyncedAt, now);
  if (days <= labs.windowDays)
    return `Adventure Labs ${areaLabel} were only partly updated in the last ${labs.windowDays} days.`;
  return `Adventure Labs ${areaLabel} were last updated ${days} days ago.`;
}
