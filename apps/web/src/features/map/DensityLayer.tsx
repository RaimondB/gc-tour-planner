// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  DENSITY_MIN_ZOOM,
  densityResolutionForZoom,
  type DensityBand,
  type DensityGridInput,
} from "@gctp/shared/tours";
import { fetchDensityGrid } from "../../lib/api.js";
import { CACHES_KEY } from "../../lib/refresh.js";
import {
  hexViewKey,
  useHexOverlay,
  useHexView,
  type HexFeature,
} from "./use-hex-overlay.js";

/** A purple scale, apart from the data-age colours and the cache markers. Shared with the legend. */
export const DENSITY_COLORS: Record<DensityBand, string> = {
  "5-9": "#b39ddb",
  "10-19": "#9575cd",
  "20-39": "#7e57c2",
  "40+": "#5e35b1",
};
/** Low bands stay faint so the real hotspots pop. */
const OPACITY: Record<DensityBand, number> = {
  "5-9": 0.08,
  "10-19": 0.22,
  "20-39": 0.42,
  "40+": 0.6,
};
/** Hexagons below this get no number, to keep the map readable. */
const LABEL_FROM = 10;

/** Discovery's pool settings, without the view. */
export type DensityPool = Omit<
  DensityGridInput,
  "west" | "south" | "east" | "north" | "res"
>;

/**
 * Cache-density overlay (FR-M17, ADR-0050): how many caches a short walk
 * around each spot reaches — cluster discovery's pool — on H3 hexagons, so a
 * likely cluster stands out before running discovery or drawing an area.
 */
export function DensityLayer({
  enabled,
  pool,
}: {
  enabled: boolean;
  pool: DensityPool;
}): null {
  const view = useHexView(DENSITY_MIN_ZOOM, densityResolutionForZoom);
  const query = useQuery({
    queryKey: [...CACHES_KEY, "density-grid", hexViewKey(view), pool],
    queryFn: ({ signal }) =>
      fetchDensityGrid(
        {
          west: view!.bbox.minLng,
          south: view!.bbox.minLat,
          east: view!.bbox.maxLng,
          north: view!.bbox.maxLat,
          res: view!.res,
          ...pool,
        },
        signal,
      ),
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
            label: c.count >= LABEL_FROM ? c.count : undefined,
            hover: densityText(c.count),
          }))
        : null,
    [data],
  );
  useHexOverlay({
    id: "gctp-density",
    cells,
    colors: DENSITY_COLORS,
    opacity: OPACITY,
  });
  return null;
}

export function densityText(count: number): string {
  return `${count} caches within a short walk`;
}
