// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Gpx } from "@gctp/shared";
import { describe, expect, it } from "vitest";
import { cacheGpx, type DeviceGpxCache } from "./cache-gpx.js";

const base: DeviceGpxCache = {
  id: 7,
  code: "GCTEST1",
  name: "Test traditional",
  type: "Traditional",
  lat: 52.005,
  lon: 5.005,
  difficulty: 1.5,
  terrain: 2,
  size: "Small",
  found: false,
  archived: false,
  disabled: false,
};

describe("cacheGpx (FR-D2.6)", () => {
  it("writes the compact pocket-query form a GPS handheld reads as a geocache", () => {
    const xml = cacheGpx("Test tour", [base]);
    expect(xml).toContain(
      '<wpt lat="52.005000" lon="5.005000"><name>GCTEST1</name><desc>Test traditional</desc>' +
        "<sym>Geocache</sym><type>Geocache|Traditional Cache</type>" +
        '<groundspeak:cache id="7" available="True" archived="False">' +
        "<groundspeak:name>Test traditional</groundspeak:name>" +
        "<groundspeak:type>Traditional Cache</groundspeak:type>" +
        "<groundspeak:container>Small</groundspeak:container>" +
        "<groundspeak:difficulty>1.5</groundspeak:difficulty>" +
        "<groundspeak:terrain>2</groundspeak:terrain></groundspeak:cache></wpt>",
    );
    expect(xml).not.toMatch(/description|hints|logs/);
  });

  it("reads back with our own parser: code, type, D/T, size, state", () => {
    const xml = cacheGpx("Test tour", [
      base,
      { ...base, id: 8, code: "GCTEST2", type: "Multi", size: "Regular" },
      { ...base, id: 9, code: "GCTEST3", type: "Mystery", disabled: true },
      { ...base, id: 10, code: "GCTEST4", type: "EarthCache", archived: true },
    ]);
    const parsed = Gpx.parseGpx(xml);
    expect(parsed.warnings).toEqual([]);
    expect(
      parsed.caches.map((c) => [
        c.code,
        c.type,
        c.difficulty,
        c.terrain,
        c.size,
        c.disabled,
        c.archived,
      ]),
    ).toEqual([
      ["GCTEST1", "Traditional", 1.5, 2, "Small", false, false],
      ["GCTEST2", "Multi", 1.5, 2, "Regular", false, false],
      ["GCTEST3", "Mystery", 1.5, 2, "Small", true, false],
      ["GCTEST4", "EarthCache", 1.5, 2, "Small", false, true],
    ]);
  });

  it("marks a found cache with the found symbol", () => {
    expect(cacheGpx("t", [{ ...base, found: true }])).toContain(
      "<sym>Geocache Found</sym>",
    );
  });

  it("sends an Adventure Lab stage as a Virtual Cache, never a Lab Cache", () => {
    const xml = cacheGpx("t", [
      { ...base, code: "LCTEST1", type: "Adventure Lab", size: "Virtual" },
    ]);
    expect(xml).toContain("<type>Geocache|Virtual Cache</type>");
    expect(xml).not.toContain("Lab Cache");
  });

  it("leaves out D/T it doesn't know and names the size Not chosen", () => {
    const xml = cacheGpx("t", [
      { ...base, difficulty: null, terrain: null, size: null },
    ]);
    expect(xml).not.toContain("difficulty");
    expect(xml).not.toContain("terrain");
    expect(xml).toContain(
      "<groundspeak:container>Not chosen</groundspeak:container>",
    );
  });

  it("escapes names and drops characters XML can't hold", () => {
    const xml = cacheGpx('Tour "A" & <B>', [
      { ...base, name: "Rock & roll <here> \u0007it's" },
    ]);
    expect(xml).toContain("<name>Tour &quot;A&quot; &amp; &lt;B&gt;</name>");
    expect(xml).toContain(
      "<desc>Rock &amp; roll &lt;here&gt; it&apos;s</desc>",
    );
    expect(Gpx.parseGpx(xml).caches[0]?.name).toBe("Rock & roll <here> it's");
  });
});
