// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { mapHosts, mapStyleSource, PLAIN_STYLE } from "./map-style.js";

describe("map style source (shared by the map and the privacy policy)", () => {
  it("falls back for an unset or empty style URL and names the fallback's servers", () => {
    expect(
      typeof mapStyleSource({ VITE_MAP_STYLE_URL: "" } as ImportMetaEnv),
    ).toBe("object");
    expect(mapHosts({} as ImportMetaEnv).sort()).toEqual([
      "demotiles.maplibre.org",
      "tile.openstreetmap.org",
    ]);
  });

  it("names the configured style's host", () => {
    const env = {
      VITE_MAP_STYLE_URL: "https://tiles.example.org/styles/x/style.json",
    } as ImportMetaEnv;
    expect(mapStyleSource(env)).toBe(
      "https://tiles.example.org/styles/x/style.json",
    );
    expect(mapHosts(env)).toEqual(["tiles.example.org"]);
  });

  it("the plain style for offline contacts no server the policy doesn't name", () => {
    expect(JSON.stringify(PLAIN_STYLE)).not.toMatch(/https?:/);
  });
});
