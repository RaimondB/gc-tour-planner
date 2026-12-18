// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/** A ring of `[lon, lat]` positions, closed (first = last). */
export type Ring = [number, number][];
/** An outer ring and its holes. */
export type Polygon = Ring[];

/**
 * Parse an Osmosis polygon filter file (`.poly`), the format Geofabrik
 * publishes next to every extract (FR-R1): a name line, then sections of
 * `lon lat` lines ending in `END`, the whole file ending in `END`. A section
 * whose name starts with `!` is a hole in the outer ring before it.
 */
export function parsePoly(text: string): Polygon[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const polygons: Polygon[] = [];
  let i = 1; // line 0 is the file's name
  while (i < lines.length) {
    const header = lines[i++];
    if (header === undefined || header === "") continue;
    if (header === "END") break;
    const ring: Ring = [];
    while (i < lines.length && lines[i] !== "END") {
      const line = lines[i++]!;
      if (line === "") continue;
      const [lon, lat] = line.split(/\s+/).map(Number);
      if (!Number.isFinite(lon) || !Number.isFinite(lat))
        throw new Error(`poly: bad coordinate line "${line}"`);
      ring.push([lon!, lat!]);
    }
    i++; // the section's END
    if (ring.length < 3) throw new Error(`poly: section "${header}" too short`);
    const [fx, fy] = ring[0]!;
    const [lx, ly] = ring[ring.length - 1]!;
    if (fx !== lx || fy !== ly) ring.push([fx, fy]);
    if (header.startsWith("!")) {
      const outer = polygons[polygons.length - 1];
      if (!outer) throw new Error(`poly: hole "${header}" before any ring`);
      outer.push(ring);
    } else {
      polygons.push([ring]);
    }
  }
  if (polygons.length === 0) throw new Error("poly: no rings");
  return polygons;
}

/** The polygons as WKT `MULTIPOLYGON`, for `ST_GeomFromText(…, 4326)`. */
export function toWkt(polygons: Polygon[]): string {
  const ring = (r: Ring) => `(${r.map(([x, y]) => `${x} ${y}`).join(",")})`;
  return `MULTIPOLYGON(${polygons
    .map((p) => `(${p.map(ring).join(",")})`)
    .join(",")})`;
}
