// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { parseOutlineGeoJson } from "./geojson-outline.js";

const square = (x: number, y: number, d: number) => [
  [
    [x, y],
    [x + d, y],
    [x + d, y + d],
    [x, y + d],
    [x, y],
  ],
];

// Shaped like `osmium export -f geojson --add-unique-id=type_id` of a
// boundary relation and its members: areas get `a<2 × id>`, +1 for a
// relation; osmium leaves out the relation's `type` tag.
const exported = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: "w1",
      geometry: {
        type: "LineString",
        coordinates: [
          [0, 0],
          [1, 1],
        ],
      },
      properties: { boundary: "administrative" },
    },
    {
      type: "Feature",
      id: "a4", // from way 2
      geometry: { type: "Polygon", coordinates: square(5, 5, 0.1) },
      properties: { boundary: "administrative", admin_level: "4" },
    },
    {
      type: "Feature",
      id: "a108819", // from relation 54409
      geometry: {
        type: "MultiPolygon",
        coordinates: [square(0, 0, 10), square(20, 0, 1)],
      },
      properties: {
        name: "Skåne län",
        "name:en": "Skåne County",
      },
    },
  ],
};

describe("parseOutlineGeoJson (clipped-region outlines, ADR-0055)", () => {
  it("takes the relation's polygons and its English name", () => {
    const out = parseOutlineGeoJson(JSON.stringify(exported));
    expect(out.name).toBe("Skåne County");
    // Only the relation: the closed member way inside it is left out.
    expect(out.polygons).toHaveLength(2);
    expect(out.polygons[0]![0]![0]).toEqual([0, 0]);
  });

  it("falls back to name, then to every polygon without a relation", () => {
    const named = structuredClone(exported);
    delete (named.features[2]!.properties as Record<string, string>)["name:en"];
    expect(parseOutlineGeoJson(JSON.stringify(named)).name).toBe("Skåne län");

    const noRelation = {
      type: "FeatureCollection",
      features: [exported.features[1]],
    };
    const out = parseOutlineGeoJson(JSON.stringify(noRelation));
    expect(out.name).toBeUndefined();
    expect(out.polygons).toHaveLength(1);
  });

  it("refuses a file without polygons", () => {
    const lines = {
      type: "FeatureCollection",
      features: [exported.features[0]],
    };
    expect(() => parseOutlineGeoJson(JSON.stringify(lines))).toThrow(
      /no polygons/,
    );
  });
});
