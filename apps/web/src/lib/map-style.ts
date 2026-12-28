// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { StyleSpecification } from "maplibre-gl";

/** Every map view shows this, also the plain one: the routes come from OSM. */
export const OSM_CREDIT =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';

/**
 * The map style the app loads: the deployment's VITE_MAP_STYLE_URL, or this
 * fallback. Kept here (not in MapView) so the privacy policy can name the map
 * servers the browser actually contacts without pulling in MapLibre.
 */
export const FALLBACK_STYLE: StyleSpecification = {
  version: 8,
  // Without `glyphs`, MapLibre silently drops every `symbol` layer's
  // text-field — that's why the parking "P" label and the tour visit-order
  // numbers / direction arrows would refuse to render. Demotiles serves
  // Open Sans glyph PBFs free for development; production deployments
  // should set VITE_MAP_STYLE_URL to a hosted style that bundles its own
  // glyphs.
  glyphs: "https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf",
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: OSM_CREDIT,
    },
  },
  layers: [{ id: "osm", type: "raster", source: "osm" }],
};

/**
 * Used while the deployment's own style can't be loaded (offline, after a
 * restart): MapLibre never finishes loading without a style, and then no route,
 * stop or position shows either. It contacts no server: without `glyphs`,
 * MapLibre 6 draws the text on the device. It has no source to carry the credit,
 * so `MapView` adds `OSM_CREDIT`.
 */
export const PLAIN_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [
    {
      id: "background",
      type: "background",
      paint: { "background-color": "#e5e7eb" },
    },
  ],
};

/**
 * Empty build args arrive as "" rather than undefined, so an empty URL must
 * fall back too (MapLibre would try to fetch "" as a style.json).
 */
export function mapStyleSource(
  env: ImportMetaEnv = import.meta.env,
): string | StyleSpecification {
  const url = env.VITE_MAP_STYLE_URL;
  return typeof url === "string" && url.length > 0 ? url : FALLBACK_STYLE;
}

/** Hosts the browser fetches map data from, for the privacy policy. */
export function mapHosts(env: ImportMetaEnv = import.meta.env): string[] {
  const source = mapStyleSource(env);
  if (typeof source === "string")
    return [new URL(source, "https://invalid.local").host];
  const urls = [
    source.glyphs ?? "",
    ...Object.values(source.sources).flatMap((s) =>
      "tiles" in s ? (s.tiles ?? []) : [],
    ),
  ];
  return [
    ...new Set(
      urls
        .filter(Boolean)
        .map((u) => new URL(u.replace(/\{[^}]+\}/g, "0")).host),
    ),
  ];
}
