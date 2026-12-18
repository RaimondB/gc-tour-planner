// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { regionNamesFromIndex } from "./region-names.js";

const entry = (name: string, path: string, leaf: string) => ({
  type: "Feature",
  properties: {
    id: leaf,
    name,
    urls: { poly: `https://download.geofabrik.de/${path}/${leaf}.poly` },
  },
});

describe("region names from Geofabrik's index (FR-R1)", () => {
  it("maps the configured region path to its proper name", () => {
    const names = regionNamesFromIndex({
      features: [
        entry(
          "Nordrhein-Westfalen",
          "europe/germany/nordrhein-westfalen",
          "nordrhein-westfalen",
        ),
        entry("United Kingdom", "europe/united-kingdom", "united-kingdom"),
        entry("Europe", "europe", "europe"),
      ],
    });
    expect(names.get("europe/germany/nordrhein-westfalen")).toBe(
      "Nordrhein-Westfalen",
    );
    expect(names.get("europe/united-kingdom")).toBe("United Kingdom");
    expect(names.get("europe")).toBe("Europe");
  });

  it("yields no names for anything unexpected", () => {
    expect(regionNamesFromIndex(null).size).toBe(0);
    expect(
      regionNamesFromIndex({
        features: [
          {
            properties: {
              name: "Elsewhere",
              urls: { poly: "https://example.org/x.poly" },
            },
          },
        ],
      }).size,
    ).toBe(0);
    expect(
      regionNamesFromIndex({ features: [{ properties: { name: 1 } }] }).size,
    ).toBe(0);
  });
});
