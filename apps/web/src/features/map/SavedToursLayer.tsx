// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect } from "react";
import type * as maplibregl from "maplibre-gl";
import { useSavedTourFootprints } from "../tours/saved-tour-footprints.js";
import { usePlanningSession } from "../planning/PlanningSessionProvider.js";
import { useTourSession } from "../tours/TourSessionProvider.js";
import { applyLayerOrder } from "./map-layers.js";
import { tourNeedsUpdate } from "@gctp/shared/tours";
import { useMap } from "./MapContext.js";
import {
  filterFootprints,
  type SavedToursFilter,
} from "./saved-tours-filter.js";
import {
  ensureSavedTourBadgeIcon,
  SAVED_TOUR_BADGE_ICON,
  SAVED_TOUR_COLOR,
} from "./marker-style.js";

const SOURCE = "gctp-saved-tours";
const START_SOURCE = "gctp-saved-tours-start";
const CASING_LAYER = "gctp-saved-tours-casing";
const LINE_LAYER = "gctp-saved-tours-line";
const HIT_LAYER = "gctp-saved-tours-hit";
const START_LAYER = "gctp-saved-tours-start";
/** Amber dot on the pin of a tour that needs an update (ADR-0056). */
const WARN_LAYER = "gctp-saved-tours-warn";
/** From this zoom the tour's name shows next to its start pin. */
const LABEL_MINZOOM = 13;
const CLICKABLE = [HIT_LAYER, START_LAYER];
/**
 * Layers with their own click handlers. MapLibre fires every layer's click
 * handler under the pointer regardless of z-order, so a tap on a cache or stop
 * sitting on a footprint would ALSO open that saved tour — replacing the plan
 * on screen (e.g. a replanned edit of that very tour) with the stored one.
 */
const MARKER_LAYERS = [
  "gctp-caches-hit",
  "gctp-al-adventure-circle",
  "gctp-parking-circle",
  "gctp-tour-hit",
  "gctp-tour-stops-circle",
  "gctp-tour-stops-collapsed-circle",
  "gctp-tour-dropped-circle",
  "gctp-parking-preview-hit",
  "gctp-cluster-centroids-circle",
  "gctp-osm-parking-fill",
  "gctp-osm-parking-point",
];

/**
 * The user's saved tours on the planner map (FR-M16, ADR-0047): an indigo
 * line with a white casing, and a start pin — the same indigo loop symbol that
 * badges the tour's caches — with the tour's name beside it from zoom 13. Each footprint is a
 * simplified LineString from `GET /tours/footprints`; clicking the line or the
 * pin opens that tour via the tour session.
 *
 * Online-only enrichment: when offline we render nothing (the *open* tour has
 * its own durable IndexedDB path in {@link TourSessionProvider}; these
 * background loops are disposable). The currently-open tour — and the saved
 * tour being edited (`editingTourId`: a replan of it closes the session but
 * still stands for it) — is excluded so its bright route in {@link TourLayer}
 * doesn't ghost a dim, clickable line underneath.
 *
 * Z-order: declared low in {@link MAP_LAYER_ORDER} (below cluster previews and
 * caches), so it reads as a background hint. Clicks on the footprint line where
 * nothing else sits still register on the wide invisible hit layer.
 */
export function SavedToursLayer({
  enabled,
  filter = "all",
  editingTourId = null,
}: {
  enabled: boolean;
  /** All saved tours, or only the ones to do / done (FR-M16, ADR-0057). */
  filter?: SavedToursFilter;
  editingTourId?: string | null;
}): null {
  const { map, ready } = useMap();
  const { openTourId } = useTourSession();
  const { openTour } = usePlanningSession();
  const { footprints } = useSavedTourFootprints();

  // --- Source + layers ---------------------------------------------------
  useEffect(() => {
    if (!ready) return;

    // Don't double-draw the open tour — TourLayer owns its bright route.
    const shown = filterFootprints(footprints, filter).filter(
      (f) => f.id !== openTourId && f.id !== editingTourId,
    );
    // Disabled / offline / nothing to draw → tear the layers down so they
    // don't linger.
    if (!enabled || shown.length === 0) {
      removeLayers(map);
      return;
    }
    upsertGeoJsonSource(map, SOURCE, {
      type: "FeatureCollection",
      features: shown.map((f) => ({
        type: "Feature",
        geometry: f.geometry,
        properties: { id: f.id, name: f.name },
      })),
    });
    upsertGeoJsonSource(map, START_SOURCE, {
      type: "FeatureCollection",
      features: shown
        .filter((f) => f.geometry.coordinates.length > 0)
        .map((f) => ({
          type: "Feature",
          geometry: { type: "Point", coordinates: f.geometry.coordinates[0]! },
          properties: {
            id: f.id,
            name: f.name,
            needsUpdate: tourNeedsUpdate(f) ? 1 : 0,
          },
        })),
    });

    if (!map.getLayer(CASING_LAYER)) {
      map.addLayer({
        id: CASING_LAYER,
        type: "line",
        source: SOURCE,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#ffffff",
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3, 15, 6],
          "line-opacity": 0.8,
        },
      });
    }

    if (!map.getLayer(LINE_LAYER)) {
      map.addLayer({
        id: LINE_LAYER,
        type: "line",
        source: SOURCE,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": SAVED_TOUR_COLOR,
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.5, 15, 3.5],
          "line-opacity": 0.75,
        },
      });
    }
    if (!map.getLayer(START_LAYER) && ensureSavedTourBadgeIcon(map)) {
      // The tour pin at its start, with the name beside it once zoomed in.
      map.addLayer({
        id: START_LAYER,
        type: "symbol",
        source: START_SOURCE,
        layout: {
          "icon-image": SAVED_TOUR_BADGE_ICON,
          "icon-size": ["interpolate", ["linear"], ["zoom"], 8, 0.8, 14, 1.1],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "text-field": ["step", ["zoom"], "", LABEL_MINZOOM, ["get", "name"]],
          "text-font": ["Noto Sans Bold"],
          "text-size": 11,
          "text-anchor": "left",
          "text-max-width": 18,
          "text-offset": [1.1, 0],
          "text-optional": true,
        },
        paint: {
          "text-color": SAVED_TOUR_COLOR,
          "text-halo-color": "#ffffff",
          "text-halo-width": 1.6,
        },
      });
    }
    if (!map.getLayer(WARN_LAYER)) {
      map.addLayer({
        id: WARN_LAYER,
        type: "circle",
        source: START_SOURCE,
        filter: ["==", ["get", "needsUpdate"], 1],
        paint: {
          "circle-radius": 4.5,
          "circle-color": "#f59e0b",
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 1.5,
          "circle-translate": [8, -8],
        },
      });
    }
    if (!map.getLayer(HIT_LAYER)) {
      // Wide invisible stroke so the thin dashed line is actually clickable.
      map.addLayer({
        id: HIT_LAYER,
        type: "line",
        source: SOURCE,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#000000", "line-opacity": 0, "line-width": 12 },
      });
    }
    applyLayerOrder(map);
  }, [map, ready, enabled, filter, footprints, openTourId, editingTourId]);

  // --- Click → open the tour; pointer cursor on hover --------------------
  useEffect(() => {
    if (!ready) return;
    const handler = (
      e: maplibregl.MapMouseEvent & {
        features?: maplibregl.MapGeoJSONFeature[];
      },
    ) => {
      const id = footprintTourToOpen(map, e);
      if (id) openTour(id);
    };
    const enter = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const leave = () => {
      map.getCanvas().style.cursor = "";
    };
    for (const l of CLICKABLE) {
      map.on("click", l, handler);
      map.on("mouseenter", l, enter);
      map.on("mouseleave", l, leave);
    }
    return () => {
      for (const l of CLICKABLE) {
        map.off("click", l, handler);
        map.off("mouseenter", l, enter);
        map.off("mouseleave", l, leave);
      }
    };
  }, [map, ready, openTour]);

  // Tear down on unmount.
  useEffect(() => {
    return () => {
      if (ready) removeLayers(map);
    };
  }, [map, ready]);

  return null;
}

/**
 * The saved tour a footprint click should open, or null when the tap landed on
 * a marker that handles it (see {@link MARKER_LAYERS}).
 */
export function footprintTourToOpen(
  map: Pick<maplibregl.Map, "getLayer" | "queryRenderedFeatures">,
  e: Pick<maplibregl.MapMouseEvent, "point"> & {
    features?: { properties: unknown }[];
  },
): string | null {
  const markers = MARKER_LAYERS.filter((l) => map.getLayer(l));
  if (
    markers.length > 0 &&
    map.queryRenderedFeatures(e.point, { layers: markers }).length > 0
  )
    return null;
  return (
    (e.features?.[0]?.properties as { id?: string } | undefined)?.id ?? null
  );
}

function removeLayers(map: maplibregl.Map): void {
  for (const id of [
    WARN_LAYER,
    START_LAYER,
    HIT_LAYER,
    LINE_LAYER,
    CASING_LAYER,
  ]) {
    if (map.getLayer(id)) map.removeLayer(id);
  }
  for (const id of [SOURCE, START_SOURCE])
    if (map.getSource(id)) map.removeSource(id);
}

function upsertGeoJsonSource(
  map: maplibregl.Map,
  id: string,
  collection: GeoJSON.FeatureCollection,
): void {
  const existing = map.getSource(id);
  if (existing && "setData" in existing) {
    (existing as maplibregl.GeoJSONSource).setData(collection);
    return;
  }
  map.addSource(id, { type: "geojson", data: collection });
}
