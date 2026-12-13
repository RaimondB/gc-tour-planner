// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect } from "react";
import type * as maplibregl from "maplibre-gl";
import type { ActivityDetail } from "@gctp/shared/activities";
import { useMap } from "./MapContext.js";
import { applyLayerOrder } from "./map-layers.js";

const SRC = "gctp-walked-track-src";
export const WALKED_TRACK_CASING = "gctp-walked-track-casing";
export const WALKED_TRACK_LINE = "gctp-walked-track-line";

/**
 * Cyan with a dark blue edge: stands out against the orange planned route (and
 * its amber selected leg), the indigo saved tours, forest green and white roads.
 */
const WALKED = "#00b8d4";
const WALKED_EDGE = "#01579b";

/**
 * The opened tour's imported walks on the map (FR-A2, ADR-0044): each walk's
 * recorded track as a cyan line over the planned route, so where the
 * walk left the plan shows at a glance. Always mounted (an empty list clears
 * it); ready-gated and idempotent like every layer (ADR-0029).
 */
export function WalkedTrackLayer({
  walks,
}: {
  walks: readonly ActivityDetail[];
}): null {
  const { map, ready } = useMap();

  useEffect(() => {
    if (!ready) return;
    const data: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: walks.map((w) => ({
        type: "Feature",
        properties: { id: w.id },
        geometry: {
          type: "LineString",
          coordinates: w.points.map((p) => [p[1], p[2]]),
        },
      })),
    };
    const src = map.getSource(SRC) as maplibregl.GeoJSONSource | undefined;
    if (src) src.setData(data);
    else map.addSource(SRC, { type: "geojson", data });
    if (!map.getLayer(WALKED_TRACK_CASING))
      map.addLayer({
        id: WALKED_TRACK_CASING,
        type: "line",
        source: SRC,
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": WALKED_EDGE,
          "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3.5, 14, 6],
          "line-opacity": 0.9,
        },
      });
    if (!map.getLayer(WALKED_TRACK_LINE))
      map.addLayer({
        id: WALKED_TRACK_LINE,
        type: "line",
        source: SRC,
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": WALKED,
          "line-width": ["interpolate", ["linear"], ["zoom"], 9, 2, 14, 3.5],
        },
      });
    applyLayerOrder(map);
  }, [map, ready, walks]);

  return null;
}
