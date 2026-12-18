// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { parsePoly, toWkt } from "./poly.js";

const POLY = `somewhere
1
   4.0E+00   50.0E+00
   6.0   50.0
   6.0   52.0
   4.0   52.0
END
!1-hole
   4.5   50.5
   5.0   50.5
   5.0   51.0
   4.5   50.5
END
2
   7.0   50.0
   8.0   50.0
   8.0   51.0
END
END
`;

describe("parsePoly (FR-R1)", () => {
  it("reads outer rings, their holes, and closes open rings", () => {
    const polys = parsePoly(POLY);
    expect(polys).toHaveLength(2);
    expect(polys[0]).toHaveLength(2); // outer + hole
    expect(polys[0]![0]![0]).toEqual([4, 50]);
    expect(polys[0]![0]!.at(-1)).toEqual([4, 50]); // closed
    expect(polys[1]![0]).toHaveLength(4); // 3 points + closing point
  });

  it("writes a MULTIPOLYGON with holes", () => {
    const wkt = toWkt(parsePoly(POLY));
    expect(
      wkt.startsWith("MULTIPOLYGON(((4 50,6 50,6 52,4 52,4 50),(4.5 50.5,"),
    ).toBe(true);
    expect(wkt.endsWith("((7 50,8 50,8 51,7 50)))")).toBe(true);
  });

  it("refuses a file with a broken coordinate or no rings", () => {
    expect(() => parsePoly("x\n1\n  4 fifty\nEND\nEND\n")).toThrow(
      /bad coordinate/,
    );
    expect(() => parsePoly("x\nEND\n")).toThrow(/no rings/);
    expect(() => parsePoly("x\n!h\n 1 1\n 2 2\n 1 2\nEND\nEND\n")).toThrow(
      /before any ring/,
    );
  });
});
