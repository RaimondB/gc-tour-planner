// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  cellToLatLng,
  getHexagonEdgeLengthAvg,
  latLngToCell,
  UNITS,
} from "h3-js";
import { describe, expect, it } from "vitest";
import { buildFreshnessGrid, fetchBboxFor } from "./freshness-grid.js";

const NOW = new Date("2026-12-13T10:00:00Z");
const RES = 8;
const VIEW = { west: 5.9, south: 51.95, east: 6.0, north: 52.05 };

/** A point at the centre of the res-8 cell holding (lng, lat). */
function cellCentre(lng: number, lat: number): { lng: number; lat: number } {
  const [cLat, cLng] = cellToLatLng(latLngToCell(lat, lng, RES));
  return { lng: cLng, lat: cLat };
}

describe("buildFreshnessGrid", () => {
  it("bins caches into H3 cells with counts, stale share, p75 age, oldest date and band", () => {
    const a = cellCentre(5.95, 52.0);
    const b = cellCentre(5.92, 51.97);
    const grid = buildFreshnessGrid(
      [
        { ...a, dataDate: "2026-12-12" },
        { ...a, dataDate: "2026-12-12" },
        { ...a, dataDate: "2026-12-12" },
        { ...a, dataDate: "2026-05-25" },
        { ...b, dataDate: "2026-11-01" },
        { ...b, dataDate: "2026-10-01" },
      ],
      VIEW,
      RES,
      NOW,
    );
    expect(grid.res).toBe(RES);
    expect(grid.cells).toHaveLength(2);
    const ca = grid.cells.find(
      (c) => c.h3 === latLngToCell(a.lat, a.lng, RES),
    )!;
    expect(ca).toMatchObject({
      count: 4,
      stale: 1,
      p75AgeDays: 1,
      oldestDate: "2026-05-25",
      band: "fresh", // 1 of 4 old is not more than 25%
    });
    const cb = grid.cells.find(
      (c) => c.h3 === latLngToCell(b.lat, b.lng, RES),
    )!;
    expect(cb).toMatchObject({ count: 2, stale: 2, band: "old" });
    expect(cb.p75AgeDays).toBe(73);
  });

  it("returns a closed GeoJSON-order hexagon outline", () => {
    const a = cellCentre(5.95, 52.0);
    const [cell] = buildFreshnessGrid(
      [{ ...a, dataDate: "2026-12-12" }],
      VIEW,
      RES,
      NOW,
    ).cells;
    expect(cell!.boundary).toHaveLength(7);
    expect(cell!.boundary[0]).toEqual(cell!.boundary[6]);
    const [lng, lat] = cell!.boundary[0]!;
    expect(lng).toBeCloseTo(5.95, 1);
    expect(lat).toBeCloseTo(52.0, 1);
  });

  it("drops cells too far outside the view to touch it", () => {
    const far = cellCentre(6.3, 52.0);
    const grid = buildFreshnessGrid(
      [{ ...far, dataDate: "2026-12-12" }],
      VIEW,
      RES,
      NOW,
    );
    expect(grid.cells).toEqual([]);
  });
});

describe("fetchBboxFor", () => {
  it("pads the view by two average edge lengths", () => {
    const padded = fetchBboxFor(VIEW, RES);
    const edgeDegLat = getHexagonEdgeLengthAvg(RES, UNITS.m) / 111_320;
    expect(VIEW.south - padded.south).toBeCloseTo(2 * edgeDegLat, 6);
    expect(padded.west).toBeLessThan(VIEW.west - 2 * edgeDegLat); // wider in lng at 52°N
  });
});
