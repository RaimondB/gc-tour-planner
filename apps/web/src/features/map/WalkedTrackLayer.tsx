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

/** Amber: apart from the blue planned route and the indigo saved tours. */
const WALKED = "#d97706";

/**
 * The opened tour's imported walks on the map (FR-A2, ADR-0044): each walk's
 * recorded track as a thin amber line over the planned route, so where the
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
          "line-color": "#ffffff",
          "line-width": 4.5,
          "line-opacity": 0.8,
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
          "line-width": 2.5,
          "line-opacity": 0.95,
        },
      });
    applyLayerOrder(map);
  }, [map, ready, walks]);

  return null;
}
