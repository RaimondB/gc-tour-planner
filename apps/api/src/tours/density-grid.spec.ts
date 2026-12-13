// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { cellToLatLng, cellToParent, gridDisk, latLngToCell } from "h3-js";
import { describe, expect, it } from "vitest";
import { buildDensityGrid, densityFetchBbox } from "./density-grid.js";

const VIEW = { west: 5.85, south: 51.95, east: 6.05, north: 52.05 };
const BASE = 8;

/** `n` points at the centre of the res-8 cell holding (lng, lat). */
function pointsAt(lng: number, lat: number, n: number) {
  const [cLat, cLng] = cellToLatLng(latLngToCell(lat, lng, BASE));
  return Array.from({ length: n }, () => ({ lng: cLng, lat: cLat }));
}

describe("buildDensityGrid", () => {
  it("gives every cell the caches in it plus its six neighbours", () => {
    const centre = latLngToCell(52.0, 5.95, BASE);
    const [neighbour] = gridDisk(centre, 1).filter((c) => c !== centre);
    const [nLat, nLng] = cellToLatLng(neighbour!);
    const grid = buildDensityGrid(
      [...pointsAt(5.95, 52.0, 4), ...pointsAt(nLng, nLat, 3)],
      VIEW,
      BASE,
    );
    const byId = new Map(grid.cells.map((c) => [c.h3, c]));
    expect(byId.get(centre)).toMatchObject({ count: 7, band: "5-9" });
    expect(byId.get(neighbour!)).toMatchObject({ count: 7, band: "5-9" });
    // An empty cell next to the 4-cache cell only (not the 3) reaches 4 → not drawn,
    // one touching both reaches 7.
    const shared = gridDisk(centre, 1).filter(
      (c) =>
        c !== centre && c !== neighbour && gridDisk(neighbour!, 1).includes(c),
    );
    for (const c of shared) expect(byId.get(c)?.count).toBe(7);
    expect(grid.cells.every((c) => c.count >= 5)).toBe(true);
  });

  it("zoomed out, a hexagon shows its best patch, not an average", () => {
    const dense = pointsAt(5.95, 52.0, 25);
    const sparse = pointsAt(5.9, 51.97, 1);
    const grid = buildDensityGrid([...dense, ...sparse], VIEW, 6);
    const parent = cellToParent(latLngToCell(52.0, 5.95, BASE), 6);
    const cell = grid.cells.find((c) => c.h3 === parent);
    expect(cell).toMatchObject({ count: 25, band: "20-39" });
    expect(grid.res).toBe(6);
  });

  it("returns closed hexagon outlines and nothing outside the view", () => {
    const grid = buildDensityGrid(
      [...pointsAt(5.95, 52.0, 10), ...pointsAt(6.6, 52.0, 10)],
      VIEW,
      BASE,
    );
    expect(grid.cells.length).toBeGreaterThan(0);
    for (const c of grid.cells) {
      expect(c.boundary[0]).toEqual(c.boundary[c.boundary.length - 1]);
      const [lat, lng] = cellToLatLng(c.h3);
      expect(lng).toBeLessThan(6.2);
      expect(lat).toBeGreaterThan(51.9);
    }
  });
});

describe("densityFetchBbox", () => {
  it("reaches further than the view by the neighbour rings", () => {
    const b = densityFetchBbox(VIEW, BASE);
    expect(b.west).toBeLessThan(VIEW.west - 0.02);
    expect(b.north).toBeGreaterThan(VIEW.north + 0.015);
  });
});
