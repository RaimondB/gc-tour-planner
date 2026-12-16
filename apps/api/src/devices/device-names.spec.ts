// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Devices } from "@gctp/shared";
import { describe, expect, it } from "vitest";
import {
  deviceLabels,
  deviceNames,
  placePart,
} from "./device-tours.service.js";

const names = (tours: [string, number][]) => [
  ...deviceNames(
    tours.map(([name, meters], i) => ({ id: String(i), name, meters })),
  ).values(),
];

describe("device tour names (FR-D2: short but distinct)", () => {
  it("keeps the place, drops the stats and separators in every naming style", () => {
    expect(placePart("Wageningen — 8.3 km · 12 caches")).toBe("Wageningen");
    expect(placePart("8.3 km loop · 12 caches")).toBe("loop");
    expect(placePart("Ede 15c 9km")).toBe("Ede");
    expect(placePart("ede-14c-6km")).toBe("ede");
    expect(placePart("rhenen-40cal-10km")).toBe("rhenen");
    expect(placePart("Bospark")).toBe("Bospark");
  });

  it("adds the measured distance and stays within the device limit", () => {
    const out = names([
      ["Wageningen — 8.3 km · 12 caches", 8300],
      ["Bospark noordoost — 6.2 km · 20 caches", 6200],
      ["Adventure Lab day walk 6 dec", 4100],
      ["rhenen-40cal-10km", 10_400],
    ]);
    expect(out).toEqual([
      "Wageningen 8.3k",
      "Bospa…doost 6.2k",
      "Adven…6 dec 4.1k",
      "rhenen 10k",
    ]);
    for (const n of out)
      expect(n.length).toBeLessThanOrEqual(Devices.DEVICE_NAME_MAX);
  });

  it("long places that differ only in the middle-cut part still differ at the ends", () => {
    const [a, b] = names([
      ["Bospark noordoost — 6.2 km · 20 caches", 6200],
      ["Bospark zuidwest — 6.2 km · 21 caches", 6200],
    ]);
    expect(a).not.toBe(b);
  });

  it("places whose cut names collide get ·2 on the course but keep their full labels", () => {
    const tours = [
      { id: "a", name: "Bospark noordoost — 6.2 km", meters: 6200 },
      { id: "b", name: "Bospark nieuwdoost — 6.2 km", meters: 6200 },
    ];
    expect([...deviceNames(tours).values()]).toEqual([
      "Bospa…doost 6.2k",
      "Bospa…doost 6.2k·2",
    ]);
    expect([...deviceLabels(tours).values()]).toEqual([
      "Bospark noordoost",
      "Bospark nieuwdoost",
    ]);
  });

  it("numbers newer tours that would collide; the oldest keeps its name", () => {
    expect(
      names([
        ["Ede 17c 7km", 7000],
        ["Ede 20c 7km", 7000],
        ["Ede 18c 7km", 7000],
      ]),
    ).toEqual(["Ede 7.0k", "Ede 7.0k·2", "Ede 7.0k·3"]);
  });
});

describe("device tour labels (FR-D2: the full name to list)", () => {
  const labels = (tours: [string, number][]) => [
    ...deviceLabels(
      tours.map(([name, meters], i) => ({ id: String(i), name, meters })),
    ).values(),
  ];

  it("keeps the whole place, without stats or distance", () => {
    expect(
      labels([
        ["Bospark noordoost — 6.2 km · 20 caches", 6200],
        ["Adventure Lab day walk 6 dec", 4100],
        ["8.3 km · 12 caches", 8300],
      ]),
    ).toEqual([
      "Bospark noordoost",
      "Adventure Lab day walk 6 dec",
      "8.3 km · 12 caches",
    ]);
  });

  it("numbers newer tours with the same place and distance only", () => {
    expect(
      labels([
        ["Ede 17c 7km", 7000],
        ["Ede 20c 7km", 7000],
        ["Ede 18c 9km", 9000],
      ]),
    ).toEqual(["Ede", "Ede·2", "Ede"]);
  });

  it("cuts a very long place in the middle, within the label limit", () => {
    const [l] = labels([["x".repeat(30) + " " + "y".repeat(30), 5000]]);
    expect(l!.length).toBeLessThanOrEqual(Devices.DEVICE_LABEL_MAX);
    expect(l).toMatch(/^x+…y+$/);
  });
});
