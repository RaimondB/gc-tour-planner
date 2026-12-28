// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  CACHE_FRESH_DAYS,
  FRESHNESS_MIN_ZOOM,
  h3ResolutionForZoom,
  type FreshnessBand,
} from "@gctp/shared/caches";
import { fetchFreshnessGrid } from "../../lib/api.js";
import { CACHES_KEY } from "../../lib/refresh.js";
import {
  hexViewKey,
  useHexOverlay,
  useHexView,
  type HexFeature,
} from "./use-hex-overlay.js";

/** Band colours, shared with the legend. Fresh is a faint green so "covered and current" reads differently from "no caches". */
export const DATA_AGE_COLORS: Record<FreshnessBand, string> = {
  fresh: "#2e7d32",
  aging: "#e0a526",
  old: "#e8772e",
  "very-old": "#c62828",
};
const OPACITY: Record<FreshnessBand, number> = {
  fresh: 0.1,
  aging: 0.26,
  old: 0.26,
  "very-old": 0.26,
};

/**
 * Data-age overlay (FR-I22, ADR-0049 §6): the user's cache data in the view as
 * H3 hexagons, coloured by how old it is and numbered with how many caches
 * weren't updated in {@link CACHE_FRESH_DAYS} days — where to import next.
 * Resolution follows zoom ({@link h3ResolutionForZoom}); below
 * {@link FRESHNESS_MIN_ZOOM} the overlay is off.
 */
export function DataAgeLayer({ enabled }: { enabled: boolean }): null {
  const view = useHexView(FRESHNESS_MIN_ZOOM, h3ResolutionForZoom);
  const query = useQuery({
    queryKey: [...CACHES_KEY, "freshness-grid", hexViewKey(view)],
    queryFn: ({ signal }) => fetchFreshnessGrid(view!.bbox, view!.res, signal),
    enabled: enabled && view !== null,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
  const data = enabled && view ? query.data : undefined;
  const cells = useMemo<HexFeature[] | null>(
    () =>
      data
        ? data.cells.map((c) => ({
            h3: c.h3,
            boundary: c.boundary,
            band: c.band,
            label: c.stale,
            hover: dataAgeText(c),
          }))
        : null,
    [data],
  );
  useHexOverlay({
    id: "gctp-data-age",
    cells,
    colors: DATA_AGE_COLORS,
    opacity: OPACITY,
  });
  return null;
}

/** "23 caches · 17 not updated in 7 days · oldest 25 May 2026". */
export function dataAgeText(p: {
  count: number;
  stale: number;
  oldestDate: string;
}): string {
  const oldest = new Date(`${p.oldestDate}T00:00:00Z`).toLocaleDateString(
    undefined,
    { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" },
  );
  const caches = `${p.count} ${p.count === 1 ? "cache" : "caches"}`;
  return p.stale === 0
    ? `${caches} · all updated in the last ${CACHE_FRESH_DAYS} days`
    : `${caches} · ${p.stale} not updated in ${CACHE_FRESH_DAYS} days · oldest ${oldest}`;
}
