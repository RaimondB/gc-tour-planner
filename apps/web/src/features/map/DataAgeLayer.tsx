// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useMemo } from "react";
import * as maplibregl from "maplibre-gl";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  CACHE_FRESH_DAYS,
  FRESHNESS_MIN_ZOOM,
  h3ResolutionForZoom,
  type FreshnessBand,
  type FreshnessGrid,
} from "@gctp/shared/caches";
import { fetchFreshnessGrid } from "../../lib/api.js";
import { applyLayerOrder } from "./map-layers.js";
import { useMap } from "./MapContext.js";
import { useViewportBbox } from "./useViewportBbox.js";

const SOURCE = "gctp-data-age";
const FILL_LAYER = "gctp-data-age-fill";
const LINE_LAYER = "gctp-data-age-line";
const LABEL_LAYER = "gctp-data-age-label";

/** Band colours, shared with the legend. Fresh is a faint green so "covered and current" reads differently from "no caches". */
export const DATA_AGE_COLORS: Record<FreshnessBand, string> = {
  fresh: "#2e7d32",
  aging: "#e0a526",
  old: "#e8772e",
  "very-old": "#c62828",
};

/**
 * Data-age overlay (FR-I22, ADR-0049 §6): the user's cache data in the view as
 * H3 hexagons, coloured by how old it is and numbered with how many caches
 * weren't updated in {@link CACHE_FRESH_DAYS} days — where to import next.
 *
 * Hexagons don't take taps: a tap in Find still moves the search circle, and
 * the area notice then gives the details there. On desktop, hovering shows
 * them. Resolution follows zoom ({@link h3ResolutionForZoom}); below
 * {@link FRESHNESS_MIN_ZOOM} the overlay is off.
 */
export function DataAgeLayer({ enabled }: { enabled: boolean }): null {
  const { map, ready } = useMap();
  const bbox = useViewportBbox({
    minZoom: FRESHNESS_MIN_ZOOM,
    debounceMs: 300,
  });
  const res = useMemo(
    () => (bbox && ready ? h3ResolutionForZoom(map.getZoom()) : null),
    // The bbox changes on every moveend, zoom included.
    [bbox, ready, map],
  );

  const query = useQuery({
    queryKey: [
      "caches",
      "freshness-grid",
      res,
      bbox &&
        [bbox.minLng, bbox.minLat, bbox.maxLng, bbox.maxLat].map((v) =>
          v.toFixed(3),
        ),
    ],
    queryFn: ({ signal }) => fetchFreshnessGrid(bbox!, res!, signal),
    enabled: enabled && bbox !== null && res !== null,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  const data = enabled && bbox ? query.data : undefined;

  useEffect(() => {
    if (!ready) return;
    if (!data) {
      removeLayers(map);
      return;
    }
    const collection = toFeatureCollection(data);
    const existing = map.getSource(SOURCE);
    if (existing && "setData" in existing)
      (existing as maplibregl.GeoJSONSource).setData(collection);
    else map.addSource(SOURCE, { type: "geojson", data: collection });

    const color: maplibregl.ExpressionSpecification = [
      "match",
      ["get", "band"],
      "fresh",
      DATA_AGE_COLORS.fresh,
      "aging",
      DATA_AGE_COLORS.aging,
      "old",
      DATA_AGE_COLORS.old,
      DATA_AGE_COLORS["very-old"],
    ];
    if (!map.getLayer(FILL_LAYER)) {
      map.addLayer({
        id: FILL_LAYER,
        type: "fill",
        source: SOURCE,
        paint: {
          "fill-color": color,
          "fill-opacity": ["match", ["get", "band"], "fresh", 0.1, 0.26],
        },
      });
    }
    if (!map.getLayer(LINE_LAYER)) {
      map.addLayer({
        id: LINE_LAYER,
        type: "line",
        source: SOURCE,
        paint: { "line-color": color, "line-opacity": 0.55, "line-width": 1 },
      });
    }
    if (!map.getLayer(LABEL_LAYER)) {
      map.addLayer({
        id: LABEL_LAYER,
        type: "symbol",
        source: SOURCE,
        filter: [">", ["get", "stale"], 0],
        layout: {
          "text-field": ["to-string", ["get", "stale"]],
          "text-font": ["Noto Sans Bold"],
          "text-size": 12,
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#3b2a00",
          "text-halo-color": "#ffffff",
          "text-halo-width": 1.5,
        },
      });
    }
    applyLayerOrder(map);
  }, [map, ready, data]);

  // Desktop hover: the numbers behind a hexagon.
  useEffect(() => {
    if (!ready) return;
    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      className: "data-age-popup",
    });
    const onMove = (e: maplibregl.MapMouseEvent) => {
      if (!map.getLayer(FILL_LAYER)) return;
      const f = map.queryRenderedFeatures(e.point, { layers: [FILL_LAYER] })[0];
      if (!f) {
        popup.remove();
        return;
      }
      const p = f.properties as {
        count: number;
        stale: number;
        oldestDate: string;
      };
      popup.setLngLat(e.lngLat).setText(dataAgeText(p)).addTo(map);
    };
    const onOut = () => popup.remove();
    map.on("mousemove", onMove);
    map.getCanvas().addEventListener("mouseleave", onOut);
    return () => {
      map.off("mousemove", onMove);
      map.getCanvas()?.removeEventListener("mouseleave", onOut);
      popup.remove();
    };
  }, [map, ready]);

  useEffect(() => {
    return () => {
      if (ready) removeLayers(map);
    };
  }, [map, ready]);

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

function toFeatureCollection(grid: FreshnessGrid): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: grid.cells.map((c) => ({
      type: "Feature",
      geometry: { type: "Polygon", coordinates: [c.boundary] },
      properties: {
        h3: c.h3,
        band: c.band,
        count: c.count,
        stale: c.stale,
        oldestDate: c.oldestDate,
      },
    })),
  };
}

function removeLayers(map: maplibregl.Map): void {
  for (const id of [LABEL_LAYER, LINE_LAYER, FILL_LAYER])
    if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource(SOURCE)) map.removeSource(SOURCE);
}
