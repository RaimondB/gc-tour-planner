// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect } from "react";
import type * as maplibregl from "maplibre-gl";
import type { SearchParams } from "../../lib/search-params.js";
import { lockZoomToCenter } from "./center-locked-zoom.js";
import { applyLayerOrder } from "./map-layers.js";
import {
  handlePosition,
  radiusFromPoint,
  radiusLabel,
  snapRadius,
} from "./radius-handle.js";
import { useMap } from "./MapContext.js";
import {
  ensureRadiusGripImage,
  RADIUS_GRIP_ICON,
} from "./radius-grip-image.js";

const SOURCE_ID = "gctp-radius";
const LINE_LAYER = "gctp-radius-line";
const CENTER_SOURCE = "gctp-search-center";
const CENTER_LAYER = "gctp-search-center-dot";
const HANDLE_SOURCE = "gctp-radius-handle";
const HANDLE_HIT = "gctp-radius-handle-hit";
const HANDLE_DOT = "gctp-radius-handle";
const HANDLE_LABEL = "gctp-radius-handle-label";
const HANDLE_LAYERS = [HANDLE_HIT, HANDLE_DOT, HANDLE_LABEL];

function handleFc(
  center: [number, number],
  radiusM: number,
): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: handlePosition(center, radiusM),
        },
        properties: { label: radiusLabel(radiusM) },
      },
    ],
  };
}

/**
 * Draws a circle around the current search center plus a dot at the center.
 * The circle is approximated as a 64-vertex polygon — accurate to a few meters
 * at any reasonable search radius and cheap enough to regenerate on every
 * params change.
 *
 * `interactive` (the "Find caches" step) pins the circle to the viewport
 * centre — a reticle. Panning the map repositions the search area: the circle
 * is redrawn at the live map centre every frame and the new centre is
 * committed on settle. Zooming never moves it: in that step every zoom gesture
 * zooms around the centre (center-locked-zoom.ts). Outside that step the circle is dimmed, non-interactive
 * context, frozen at the last committed centre — so a stray map gesture never
 * shifts an area the user has already clustered.
 */
export function RadiusLayer({
  params,
  interactive = false,
  onCenterChange,
  onRadiusChange,
}: {
  params: SearchParams;
  interactive?: boolean;
  /** Called (on map settle, in the Find step) with the new viewport centre. */
  onCenterChange?: (center: [number, number]) => void;
  /** Called (Find step) when the user drags the radius handle and lets go. */
  onRadiusChange?: (radiusM: number) => void;
}): null {
  const { map, ready } = useMap();

  useEffect(() => {
    if (!ready) return;

    const polygon = circlePolygon(params.center, params.radiusM);
    const fc: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: [{ type: "Feature", geometry: polygon, properties: {} }],
    };
    const centerFc: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: { type: "Point", coordinates: params.center },
          properties: {},
        },
      ],
    };

    upsert(map, SOURCE_ID, fc);
    upsert(map, CENTER_SOURCE, centerFc);
    upsert(map, HANDLE_SOURCE, handleFc(params.center, params.radiusM));

    if (!map.getLayer(LINE_LAYER)) {
      map.addLayer(
        {
          id: LINE_LAYER,
          type: "line",
          source: SOURCE_ID,
          paint: {
            "line-color": "#2563eb",
            "line-width": 1.5,
            "line-dasharray": [4, 2],
          },
        },
        firstSymbolOrCachesLayer(map),
      );
    }
    if (!map.getLayer(CENTER_LAYER)) {
      map.addLayer({
        id: CENTER_LAYER,
        type: "circle",
        source: CENTER_SOURCE,
        paint: {
          "circle-radius": 5,
          "circle-color": "#2563eb",
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
        },
      });
    }
    if (!map.getLayer(HANDLE_DOT)) {
      // A larger, near-invisible circle is the touch target; the grip and the
      // radius label are what the user sees. Hidden outside the Find step.
      map.addLayer({
        id: HANDLE_HIT,
        type: "circle",
        source: HANDLE_SOURCE,
        layout: { visibility: "none" },
        paint: {
          "circle-radius": 22,
          "circle-color": "#2563eb",
          "circle-opacity": 0.01,
        },
      });
      if (ensureRadiusGripImage(map)) {
        // A splitter-style grip: vertical pill with grip lines.
        map.addLayer({
          id: HANDLE_DOT,
          type: "symbol",
          source: HANDLE_SOURCE,
          layout: {
            visibility: "none",
            "icon-image": RADIUS_GRIP_ICON,
            "icon-allow-overlap": true,
            "icon-ignore-placement": true,
          },
        });
      } else {
        map.addLayer({
          id: HANDLE_DOT,
          type: "circle",
          source: HANDLE_SOURCE,
          layout: { visibility: "none" },
          paint: {
            "circle-radius": 9,
            "circle-color": "#ffffff",
            "circle-stroke-color": "#2563eb",
            "circle-stroke-width": 3,
          },
        });
      }
      map.addLayer({
        id: HANDLE_LABEL,
        type: "symbol",
        source: HANDLE_SOURCE,
        layout: {
          visibility: "none",
          "text-field": ["get", "label"],
          "text-font": ["Noto Sans Bold"],
          "text-size": 12,
          "text-offset": [0, -2.4],
          "text-allow-overlap": true,
          "text-ignore-placement": true,
        },
        paint: {
          "text-color": "#1e3a8a",
          "text-halo-color": "#ffffff",
          "text-halo-width": 1.5,
        },
      });
      applyLayerOrder(map);
    }
    return undefined;
  }, [map, ready, params.center, params.radiusM]);

  // Prominence: bright + grabbable handle in the "Find caches" step; dimmed,
  // smaller, ignored otherwise. Re-applied whenever `interactive` flips.
  useEffect(() => {
    if (!ready) return;
    if (map.getLayer(LINE_LAYER)) {
      map.setPaintProperty(
        LINE_LAYER,
        "line-opacity",
        interactive ? 0.9 : 0.35,
      );
      map.setPaintProperty(LINE_LAYER, "line-width", interactive ? 1.8 : 1.2);
    }
    if (map.getLayer(CENTER_LAYER)) {
      map.setPaintProperty(CENTER_LAYER, "circle-radius", interactive ? 8 : 4);
      map.setPaintProperty(
        CENTER_LAYER,
        "circle-opacity",
        interactive ? 1 : 0.4,
      );
      map.setPaintProperty(
        CENTER_LAYER,
        "circle-stroke-opacity",
        interactive ? 1 : 0.4,
      );
    }
    const handleVisible = interactive && Boolean(onRadiusChange);
    for (const id of HANDLE_LAYERS) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(
          id,
          "visibility",
          handleVisible ? "visible" : "none",
        );
      }
    }
  }, [map, ready, interactive, onRadiusChange]);

  // Radius handle — Find step only. Only a press that starts ON the handle
  // resizes (a pan elsewhere just moves the map); the map doesn't pan during
  // the drag; the radius snaps and is committed when the pointer is released.
  useEffect(() => {
    if (!ready || !interactive || !onRadiusChange) return;
    if (!map.getLayer(HANDLE_HIT)) return;
    const canvas = map.getCanvas();
    let dragging = false;
    let radius = params.radiusM;

    const draw = (center: [number, number], r: number) => {
      const ring = map.getSource(SOURCE_ID);
      if (ring && "setData" in ring) {
        (ring as maplibregl.GeoJSONSource).setData({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: circlePolygon(center, r),
              properties: {},
            },
          ],
        });
      }
      const handle = map.getSource(HANDLE_SOURCE);
      if (handle && "setData" in handle)
        (handle as maplibregl.GeoJSONSource).setData(handleFc(center, r));
    };
    const onDrag = (e: maplibregl.MapMouseEvent | maplibregl.MapTouchEvent) => {
      const c = map.getCenter();
      const center: [number, number] = [c.lng, c.lat];
      radius = snapRadius(
        radiusFromPoint(center, [e.lngLat.lng, e.lngLat.lat]),
      );
      draw(center, radius);
    };
    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      canvas.style.cursor = "";
      map.off("mousemove", onDrag);
      map.off("touchmove", onDrag);
      if (radius !== params.radiusM) onRadiusChange(radius);
    };
    const onDown = (e: maplibregl.MapMouseEvent | maplibregl.MapTouchEvent) => {
      if ("points" in e && e.points.length !== 1) return;
      e.preventDefault(); // no drag-pan for this gesture
      dragging = true;
      radius = params.radiusM;
      canvas.style.cursor = "ew-resize";
      map.on("mousemove", onDrag);
      map.on("touchmove", onDrag);
      map.once("mouseup", onUp);
      map.once("touchend", onUp);
    };
    const onEnter = () => {
      canvas.style.cursor = "ew-resize";
    };
    const onLeave = () => {
      if (!dragging) canvas.style.cursor = "";
    };
    map.on("mousedown", HANDLE_HIT, onDown);
    map.on("touchstart", HANDLE_HIT, onDown);
    map.on("mouseenter", HANDLE_HIT, onEnter);
    map.on("mouseleave", HANDLE_HIT, onLeave);
    return () => {
      map.off("mousedown", HANDLE_HIT, onDown);
      map.off("touchstart", HANDLE_HIT, onDown);
      map.off("mouseenter", HANDLE_HIT, onEnter);
      map.off("mouseleave", HANDLE_HIT, onLeave);
      map.off("mousemove", onDrag);
      map.off("touchmove", onDrag);
      canvas.style.cursor = "";
    };
  }, [map, ready, interactive, onRadiusChange, params.radiusM]);

  // Reticle follow — active only in the interactive (Find) step. The circle is
  // pinned to the viewport centre: redraw it at the live map centre on every
  // `move` frame, then commit the new centre on `moveend`. Panning the map is
  // how the user repositions the search area (no draggable centre, no
  // tap-to-set — both invited accidental moves / cache popups; the radius has
  // its own handle above).
  useEffect(() => {
    if (!ready || !interactive || !onCenterChange) return;
    if (!map.getLayer(CENTER_LAYER)) return;

    const drawAt = (center: [number, number]) => {
      const centerSrc = map.getSource(CENTER_SOURCE);
      const ringSrc = map.getSource(SOURCE_ID);
      if (centerSrc && "setData" in centerSrc) {
        (centerSrc as maplibregl.GeoJSONSource).setData({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: center },
              properties: {},
            },
          ],
        });
      }
      if (ringSrc && "setData" in ringSrc) {
        (ringSrc as maplibregl.GeoJSONSource).setData({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: circlePolygon(center, params.radiusM),
              properties: {},
            },
          ],
        });
      }
      const handleSrc = map.getSource(HANDLE_SOURCE);
      if (handleSrc && "setData" in handleSrc) {
        (handleSrc as maplibregl.GeoJSONSource).setData(
          handleFc(center, params.radiusM),
        );
      }
    };

    // Redraw the reticle at the screen centre each frame so it stays pinned
    // while the basemap + cache markers slide underneath. Runs for programmatic
    // camera moves too (e.g. framing the circle), keeping it centred throughout.
    const onMove = () => {
      const c = map.getCenter();
      drawAt([c.lng, c.lat]);
    };
    // Commit the chosen centre once the camera settles (debounced refetch
    // downstream via setParams). Only for USER-initiated moves — `originalEvent`
    // is undefined for programmatic frames (fitBounds/flyTo), so framing the
    // circle never overwrites the centre with the padded screen point. Pure
    // state update — must not move the camera.
    const onMoveEnd = (e: maplibregl.MapLibreEvent) => {
      if (!e.originalEvent) return;
      const c = map.getCenter();
      onCenterChange([c.lng, c.lat]);
    };

    map.on("move", onMove);
    map.on("moveend", onMoveEnd);
    // Zoom gestures must not move the centre (the reticle follows it): zoom
    // around the centre while this step is active, default behaviour after.
    const unlockZoom = lockZoomToCenter(map);
    return () => {
      map.off("move", onMove);
      map.off("moveend", onMoveEnd);
      unlockZoom();
    };
  }, [map, ready, interactive, onCenterChange, params.radiusM]);

  return null;
}

function upsert(
  map: maplibregl.Map,
  id: string,
  data: GeoJSON.FeatureCollection,
): void {
  const existing = map.getSource(id);
  if (existing && "setData" in existing) {
    (existing as maplibregl.GeoJSONSource).setData(data);
    return;
  }
  map.addSource(id, { type: "geojson", data });
}

/**
 * Place the radius layers below the cache markers so markers stay clickable
 * and visible. Returns undefined if no caches layer exists yet — MapLibre
 * then appends to the top, which is fine for the first paint.
 */
function firstSymbolOrCachesLayer(map: maplibregl.Map): string | undefined {
  const layers = map.getStyle().layers ?? [];
  const cachesLayer = layers.find((l) => l.id === "gctp-caches-circle");
  return cachesLayer?.id;
}

function circlePolygon(
  center: [number, number],
  radiusM: number,
  steps = 64,
): GeoJSON.Polygon {
  const [lng, lat] = center;
  const earthR = 6_378_137; // WGS84 mean radius in meters
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const ring: [number, number][] = [];
  for (let i = 0; i <= steps; i += 1) {
    const angle = (i / steps) * Math.PI * 2;
    const dx = radiusM * Math.cos(angle);
    const dy = radiusM * Math.sin(angle);
    const dLat = (dy / earthR) * (180 / Math.PI);
    const dLng = ((dx / earthR) * (180 / Math.PI)) / cosLat;
    ring.push([lng + dLng, lat + dLat]);
  }
  return { type: "Polygon", coordinates: [ring] };
}
