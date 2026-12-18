// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { latLngToCell, polygonToCells } from "h3-js";
import { RegionRequests } from "@gctp/shared";

const EARTH_RADIUS_M = 6_371_008.8;
const CIRCLE_POINTS = 32;

export interface RequestCircle {
  email: string;
  lat: number;
  lon: number;
  radiusM: number;
}

/** A circle as a closed ring of `[lat, lon]` (h3-js order), on the sphere. */
export function circleRing(
  lat: number,
  lon: number,
  radiusM: number,
): [number, number][] {
  const d = radiusM / EARTH_RADIUS_M;
  const φ1 = (lat * Math.PI) / 180;
  const λ1 = (lon * Math.PI) / 180;
  const ring: [number, number][] = [];
  for (let k = 0; k <= CIRCLE_POINTS; k++) {
    const θ = (2 * Math.PI * (k % CIRCLE_POINTS)) / CIRCLE_POINTS;
    const φ2 = Math.asin(
      Math.sin(φ1) * Math.cos(d) + Math.cos(φ1) * Math.sin(d) * Math.cos(θ),
    );
    const λ2 =
      λ1 +
      Math.atan2(
        Math.sin(θ) * Math.sin(d) * Math.cos(φ1),
        Math.cos(d) - Math.sin(φ1) * Math.sin(φ2),
      );
    ring.push([(φ2 * 180) / Math.PI, (λ2 * 180) / Math.PI]);
  }
  return ring;
}

/** The demand cells a circle counts in: those inside it, and always its centre's. */
export function circleCells(
  c: Pick<RequestCircle, "lat" | "lon" | "radiusM">,
  res = RegionRequests.DEMAND_H3_RES,
): string[] {
  const cells = new Set(
    polygonToCells(circleRing(c.lat, c.lon, c.radiusM), res),
  );
  cells.add(latLngToCell(c.lat, c.lon, res));
  return [...cells];
}

/**
 * Public demand (FR-R3): per cell, how many distinct emails ask for it. One
 * person with overlapping circles counts once per cell; no email, centre or
 * circle leaves this function — only cell ids and counts.
 */
export function demandCells(
  circles: readonly RequestCircle[],
  res = RegionRequests.DEMAND_H3_RES,
): Map<string, number> {
  const emails = new Map<string, Set<string>>();
  for (const c of circles) {
    const who = c.email.toLowerCase();
    for (const cell of circleCells(c, res)) {
      let set = emails.get(cell);
      if (!set) emails.set(cell, (set = new Set()));
      set.add(who);
    }
  }
  return new Map([...emails].map(([cell, set]) => [cell, set.size]));
}
