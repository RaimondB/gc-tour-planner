// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect } from "react";
import type * as maplibregl from "maplibre-gl";
import {
  ringAreaM2,
  thinStroke,
  type LngLat,
  type Ring,
} from "../planning/drawn-area.js";
import { applyLayerOrder } from "./map-layers.js";
import { useMap } from "./MapContext.js";
import { CLUSTER_ACCENT } from "./marker-style.js";

const SOURCE = "gctp-drawn-area";
const DRAFT_SOURCE = "gctp-drawn-area-draft";
const FILL_LAYER = "gctp-drawn-area-fill";
const LINE_LAYER = "gctp-drawn-area-line";
const DRAFT_LAYER = "gctp-drawn-area-draft";
/** Smaller strokes are taps or slips, not areas. */
const MIN_AREA_M2 = 2_000;

/**
 * The drawn area (lasso, ADR-0048): its outline and fill, and — while
 * `drawing` — the freehand stroke that makes it. While drawing, the map
 * doesn't pan, rotate or zoom by gesture: a press-and-drag draws, release
 * closes the shape and reports it. Escape cancels. Mouse, pen and touch all go
 * through pointer events on the map's canvas container.
 */
export function DrawAreaLayer({
  ring,
  drawing,
  onDrawn,
  onCancel,
}: {
  ring: Ring | null;
  drawing: boolean;
  onDrawn: (ring: Ring) => void;
  onCancel: () => void;
}): null {
  const { map, ready } = useMap();

  // The area itself.
  useEffect(() => {
    if (!ready) return;
    const data: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: ring
        ? [
            {
              type: "Feature",
              geometry: { type: "Polygon", coordinates: [[...ring, ring[0]!]] },
              properties: {},
            },
          ]
        : [],
    };
    upsert(map, SOURCE, data);
    if (!map.getLayer(FILL_LAYER)) {
      map.addLayer({
        id: FILL_LAYER,
        type: "fill",
        source: SOURCE,
        paint: { "fill-color": CLUSTER_ACCENT, "fill-opacity": 0.12 },
      });
      map.addLayer({
        id: LINE_LAYER,
        type: "line",
        source: SOURCE,
        layout: { "line-join": "round" },
        paint: {
          "line-color": CLUSTER_ACCENT,
          "line-width": 2.5,
          "line-dasharray": [2, 1.5],
        },
      });
      applyLayerOrder(map);
    }
  }, [map, ready, ring]);

  // Drawing mode.
  useEffect(() => {
    if (!ready || !drawing) return;
    const container = map.getCanvasContainer();
    const handlers = [
      map.dragPan,
      map.touchZoomRotate,
      map.doubleClickZoom,
      map.dragRotate,
      map.touchPitch,
    ];
    const wasEnabled = handlers.map((h) => h.isEnabled());
    for (const h of handlers) h.disable();
    container.style.cursor = "crosshair";
    container.style.touchAction = "none";

    let stroke: [number, number][] | null = null;
    let pointerId: number | null = null;
    const local = (e: PointerEvent): [number, number] => {
      const r = container.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const toRing = (pts: [number, number][]): Ring =>
      pts.map((p) => {
        const ll = map.unproject(p);
        return [ll.lng, ll.lat] as LngLat;
      });
    const drawDraft = (pts: [number, number][]) => {
      const coords = toRing(pts);
      upsert(map, DRAFT_SOURCE, {
        type: "FeatureCollection",
        features:
          coords.length > 1
            ? [
                {
                  type: "Feature",
                  geometry: { type: "LineString", coordinates: coords },
                  properties: {},
                },
              ]
            : [],
      });
      if (!map.getLayer(DRAFT_LAYER)) {
        map.addLayer({
          id: DRAFT_LAYER,
          type: "line",
          source: DRAFT_SOURCE,
          layout: { "line-join": "round", "line-cap": "round" },
          paint: { "line-color": CLUSTER_ACCENT, "line-width": 3 },
        });
        applyLayerOrder(map);
      }
    };
    const clearDraft = () => {
      if (map.getLayer(DRAFT_LAYER)) map.removeLayer(DRAFT_LAYER);
      if (map.getSource(DRAFT_SOURCE)) map.removeSource(DRAFT_SOURCE);
    };

    const onDown = (e: PointerEvent) => {
      if (pointerId !== null) {
        // A second finger: that's a pinch, not a lasso.
        stroke = null;
        pointerId = null;
        clearDraft();
        return;
      }
      if (e.button !== 0 && e.pointerType === "mouse") return;
      pointerId = e.pointerId;
      container.setPointerCapture(e.pointerId);
      stroke = [local(e)];
      e.preventDefault();
      e.stopPropagation();
    };
    const onMove = (e: PointerEvent) => {
      if (!stroke || e.pointerId !== pointerId) return;
      stroke.push(local(e));
      drawDraft(thinStroke(stroke, 4));
      e.preventDefault();
      e.stopPropagation();
    };
    const onUp = (e: PointerEvent) => {
      if (!stroke || e.pointerId !== pointerId) return;
      const pts = thinStroke(stroke, 6);
      stroke = null;
      pointerId = null;
      clearDraft();
      e.preventDefault();
      e.stopPropagation();
      // The release is not a tap: don't let its click open a cache popup.
      container.addEventListener("click", swallow, {
        capture: true,
        once: true,
      });
      setTimeout(
        () => container.removeEventListener("click", swallow, true),
        400,
      );
      const drawn = toRing(pts);
      if (drawn.length >= 3 && ringAreaM2(drawn) >= MIN_AREA_M2) onDrawn(drawn);
    };
    const swallow = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    // Capture phase, so MapLibre's own handlers never see a drawing stroke.
    container.addEventListener("pointerdown", onDown, true);
    container.addEventListener("pointermove", onMove, true);
    container.addEventListener("pointerup", onUp, true);
    container.addEventListener("pointercancel", onUp, true);
    window.addEventListener("keydown", onKey);
    return () => {
      container.removeEventListener("pointerdown", onDown, true);
      container.removeEventListener("pointermove", onMove, true);
      container.removeEventListener("pointerup", onUp, true);
      container.removeEventListener("pointercancel", onUp, true);
      window.removeEventListener("keydown", onKey);
      clearDraft();
      container.style.cursor = "";
      container.style.touchAction = "";
      handlers.forEach((h, i) => {
        if (wasEnabled[i]) h.enable();
      });
    };
  }, [map, ready, drawing, onDrawn, onCancel]);

  return null;
}

function upsert(
  map: maplibregl.Map,
  id: string,
  data: GeoJSON.FeatureCollection,
): void {
  const src = map.getSource(id);
  if (src && "setData" in src) (src as maplibregl.GeoJSONSource).setData(data);
  else map.addSource(id, { type: "geojson", data });
}
