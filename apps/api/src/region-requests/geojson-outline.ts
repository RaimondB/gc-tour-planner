// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import type { Polygon } from "./poly.js";

interface Feature {
  id?: unknown;
  geometry?: { type?: string; coordinates?: unknown } | null;
  properties?: Record<string, unknown> | null;
}

/** The outline of a clipped region and the name its relation carries. */
export interface Outline {
  polygons: Polygon[];
  name?: string;
}

function polygonsOf(f: Feature): Polygon[] {
  const g = f.geometry;
  if (g?.type === "Polygon") return [g.coordinates as Polygon];
  if (g?.type === "MultiPolygon") return g.coordinates as Polygon[];
  return [];
}

// osm-prep exports with `--add-unique-id=type_id`: an area's id is
// `a<2 × OSM id>`, +1 when it comes from a relation (osmium leaves the
// relation's `type` tag out).
function isRelation(f: Feature): boolean {
  const m = typeof f.id === "string" ? /^a(\d+)$/.exec(f.id) : null;
  if (m) return Number(m[1]) % 2 === 1;
  return (
    f.properties?.type === "boundary" || f.properties?.type === "multipolygon"
  );
}

/**
 * Read the outline osm-prep exports for a clipped region (ADR-0055):
 * `osmium export` of the boundary relation with its members. The relation's
 * area is the outline; closed member ways also come out as polygons and are
 * left out. The name is the relation's `name:en`, else `name`.
 */
export function parseOutlineGeoJson(text: string): Outline {
  const json = JSON.parse(text) as { features?: Feature[] };
  const features = (json.features ?? []).filter(
    (f) => polygonsOf(f).length > 0,
  );
  const relations = features.filter(isRelation);
  const chosen = relations.length > 0 ? relations : features;
  const polygons = chosen.flatMap(polygonsOf);
  if (polygons.length === 0) throw new Error("geojson: no polygons");
  const props = relations[0]?.properties ?? {};
  const name = props["name:en"] ?? props.name;
  return typeof name === "string" && name !== ""
    ? { polygons, name }
    : { polygons };
}
