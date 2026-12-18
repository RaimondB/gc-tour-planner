// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/** The copy of Geofabrik's index osm-prep keeps next to the outlines. */
export const GEOFABRIK_INDEX_FILE = "geofabrik-index.json";

/**
 * Region display names from Geofabrik's index (`index-v1-nogeom.json`):
 * `europe/germany/nordrhein-westfalen` → `Nordrhein-Westfalen`. An extract's
 * outline URL is `<region>/<leaf>.poly`, which ties an entry to the region
 * path as configured. Anything unexpected yields no names, never an error.
 */
export function regionNamesFromIndex(json: unknown): Map<string, string> {
  const names = new Map<string, string>();
  const features = (json as { features?: unknown })?.features;
  if (!Array.isArray(features)) return names;
  for (const f of features) {
    const p = (f as { properties?: Record<string, unknown> })?.properties;
    const name = p?.name;
    const poly = (p?.urls as Record<string, unknown> | undefined)?.poly;
    if (typeof name !== "string" || typeof poly !== "string") continue;
    const m = /^https:\/\/download\.geofabrik\.de\/(.+)\/([^/]+)\.poly$/.exec(
      poly,
    );
    if (!m) continue;
    const [, region, leaf] = m as unknown as [string, string, string];
    if (region === leaf || region.endsWith(`/${leaf}`)) names.set(region, name);
  }
  return names;
}
