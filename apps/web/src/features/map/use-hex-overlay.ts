// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useMemo, useRef } from "react";
import * as maplibregl from "maplibre-gl";
import { applyLayerOrder } from "./map-layers.js";
import { useMap } from "./MapContext.js";
import { useViewportBbox } from "./useViewportBbox.js";
import type { BoundingBox } from "@gctp/shared/geo";

/** One hexagon: its outline and the properties the overlay styles by. */
export interface HexFeature {
  h3: string;
  boundary: [number, number][];
  /** Picks the colour and opacity. */
  band: string;
  /** Shown in the hexagon; omitted or 0 shows nothing. */
  label?: number;
  /** Desktop hover text. */
  hover: string;
}

/**
 * The view + an H3 resolution for a zoom, refreshed on `moveend` (debounced).
 * Null below `minZoom` or before the map is ready.
 */
export function useHexView(
  minZoom: number,
  resolutionForZoom: (zoom: number) => number,
): { bbox: BoundingBox; res: number } | null {
  const { map, ready } = useMap();
  const bbox = useViewportBbox({ minZoom, debounceMs: 300 });
  return useMemo(
    () =>
      bbox && ready ? { bbox, res: resolutionForZoom(map.getZoom()) } : null,
    // The bbox changes on every moveend, zoom included.
    [bbox, ready, map, resolutionForZoom],
  );
}

/** A query-key fragment for a view: the bbox rounded so tiny jitters share a key. */
export function hexViewKey(v: { bbox: BoundingBox; res: number } | null) {
  return v
    ? [
        v.res,
        ...[v.bbox.minLng, v.bbox.minLat, v.bbox.maxLng, v.bbox.maxLat].map(
          (x) => x.toFixed(3),
        ),
      ]
    : null;
}

/**
 * H3 hexagon overlay on the planner map (data age FR-I22, cache density
 * FR-M17): fill + outline coloured by `band`, a number per hexagon, and the
 * numbers behind it on desktop hover. Hexagons don't take taps — a tap in
 * Find still moves the search circle. `cells: null` removes the layers.
 */
export function useHexOverlay({
  id,
  cells,
  colors,
  opacity,
}: {
  /** Layer/source id prefix; must be listed in MAP_LAYER_ORDER. */
  id: string;
  cells: readonly HexFeature[] | null;
  colors: Record<string, string>;
  opacity: Record<string, number>;
}): void {
  const { map, ready } = useMap();
  const source = id;
  const fill = `${id}-fill`;
  const line = `${id}-line`;
  const label = `${id}-label`;
  // Styling is fixed per overlay; read it through a ref so it never re-adds layers.
  const style = useRef({ colors, opacity });

  useEffect(() => {
    if (!ready) return;
    if (!cells) {
      removeLayers(map, source, [label, line, fill]);
      return;
    }
    const collection: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: cells.map((c) => ({
        type: "Feature",
        geometry: { type: "Polygon", coordinates: [c.boundary] },
        properties: {
          h3: c.h3,
          band: c.band,
          label: c.label ?? 0,
          hover: c.hover,
        },
      })),
    };
    const existing = map.getSource(source);
    if (existing && "setData" in existing)
      (existing as maplibregl.GeoJSONSource).setData(collection);
    else map.addSource(source, { type: "geojson", data: collection });

    const { colors: cs, opacity: os } = style.current;
    const fallbackColor = Object.values(cs).at(-1) ?? "#888888";
    const color: maplibregl.ExpressionSpecification = [
      "match",
      ["get", "band"],
      ...Object.entries(cs).flat(),
      fallbackColor,
    ] as unknown as maplibregl.ExpressionSpecification;
    const fillOpacity: maplibregl.ExpressionSpecification = [
      "match",
      ["get", "band"],
      ...Object.entries(os).flat(),
      0.3,
    ] as unknown as maplibregl.ExpressionSpecification;
    if (!map.getLayer(fill)) {
      map.addLayer({
        id: fill,
        type: "fill",
        source,
        paint: { "fill-color": color, "fill-opacity": fillOpacity },
      });
    }
    if (!map.getLayer(line)) {
      map.addLayer({
        id: line,
        type: "line",
        source,
        paint: { "line-color": color, "line-opacity": 0.55, "line-width": 1 },
      });
    }
    if (!map.getLayer(label)) {
      map.addLayer({
        id: label,
        type: "symbol",
        source,
        filter: [">", ["get", "label"], 0],
        layout: {
          "text-field": ["to-string", ["get", "label"]],
          "text-font": ["Noto Sans Bold"],
          "text-size": 12,
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#1f2937",
          "text-halo-color": "#ffffff",
          "text-halo-width": 1.5,
        },
      });
    }
    applyLayerOrder(map);
  }, [map, ready, cells, source, fill, line, label]);

  // Desktop hover: the numbers behind a hexagon.
  useEffect(() => {
    if (!ready) return;
    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      className: "hex-overlay-popup",
    });
    const onMove = (e: maplibregl.MapMouseEvent) => {
      if (!map.getLayer(fill)) return;
      const f = map.queryRenderedFeatures(e.point, { layers: [fill] })[0];
      if (!f) {
        popup.remove();
        return;
      }
      popup
        .setLngLat(e.lngLat)
        .setText(String((f.properties as { hover?: string }).hover ?? ""))
        .addTo(map);
    };
    const onOut = () => popup.remove();
    map.on("mousemove", onMove);
    map.getCanvas().addEventListener("mouseleave", onOut);
    return () => {
      map.off("mousemove", onMove);
      map.getCanvas()?.removeEventListener("mouseleave", onOut);
      popup.remove();
    };
  }, [map, ready, fill]);

  useEffect(() => {
    return () => {
      if (ready) removeLayers(map, source, [label, line, fill]);
    };
  }, [map, ready, source, fill, line, label]);
}

function removeLayers(
  map: maplibregl.Map,
  source: string,
  layers: string[],
): void {
  for (const id of layers) if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource(source)) map.removeSource(source);
}
