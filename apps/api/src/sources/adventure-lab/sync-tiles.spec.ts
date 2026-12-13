// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  distanceM,
  initialTiles,
  offset,
  splitCircle,
  type Circle,
} from "./sync-tiles.js";

const ede: Circle = { center: [5.66, 52.04], radiusM: 8000 };

/** Points spread over the disc (rings × angles), including its rim. */
function samples(c: Circle): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= 20; i++)
    for (let k = 0; k < 72; k++) {
      const d = (c.radiusM * i) / 20;
      const a = (k * Math.PI) / 36;
      out.push(offset(c.center, d * Math.cos(a), d * Math.sin(a)));
    }
  return out;
}

const covered = (p: [number, number], tiles: Circle[]) =>
  tiles.some((t) => distanceM(p, t.center) <= t.radiusM * 1.001);

describe("splitCircle", () => {
  it("gives seven half-size circles that cover the whole disc", () => {
    const parts = splitCircle(ede);
    expect(parts).toHaveLength(7);
    expect(parts.every((p) => p.radiusM === 4080)).toBe(true);
    expect(parts[0]!.center).toEqual(ede.center);
    expect(samples(ede).every((p) => covered(p, parts))).toBe(true);
  });
});

describe("initialTiles", () => {
  it("keeps a small area as one request", () => {
    expect(initialTiles({ ...ede, radiusM: 3000 }, 5000)).toHaveLength(1);
  });

  it("splits a big area into circles of at most the max radius, centre first", () => {
    const tiles = initialTiles({ ...ede, radiusM: 12_000 }, 5000);
    expect(tiles).toHaveLength(49);
    expect(tiles.every((t) => t.radiusM <= 5000)).toBe(true);
    expect(tiles[0]!.center).toEqual(ede.center);
    const d = tiles.map((t) => distanceM(t.center, ede.center));
    expect(d).toEqual([...d].sort((a, b) => a - b));
    expect(
      samples({ ...ede, radiusM: 12_000 }).every((p) => covered(p, tiles)),
    ).toBe(true);
  });
});
