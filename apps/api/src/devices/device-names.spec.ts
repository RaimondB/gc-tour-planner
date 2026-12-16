// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Devices } from "@gctp/shared";
import { describe, expect, it } from "vitest";
import { deviceLabel, deviceName, placePart } from "./device-tours.service.js";

describe("device tour names (FR-D2: short, from the tour alone)", () => {
  it("keeps the place, drops the stats and separators in every naming style", () => {
    expect(placePart("Wageningen — 8.3 km · 12 caches")).toBe("Wageningen");
    expect(placePart("8.3 km loop · 12 caches")).toBe("loop");
    expect(placePart("Ede 15c 9km")).toBe("Ede");
    expect(placePart("ede-14c-6km")).toBe("ede");
    expect(placePart("rhenen-40cal-10km")).toBe("rhenen");
    expect(placePart("Bospark")).toBe("Bospark");
  });

  it("adds the measured distance and stays within the device limit", () => {
    const out = [
      deviceName("Wageningen — 8.3 km · 12 caches", 8300),
      deviceName("Bospark noordoost — 6.2 km · 20 caches", 6200),
      deviceName("Adventure Lab day walk 6 dec", 4100),
      deviceName("rhenen-40cal-10km", 10_400),
    ];
    expect(out).toEqual([
      "Wageningen 8.3k",
      "Bospa…doost 6.2k",
      "Adven…6 dec 4.1k",
      "rhenen 10k",
    ]);
    for (const n of out)
      expect(n.length).toBeLessThanOrEqual(Devices.DEVICE_NAME_MAX);
  });

  it("long places that differ at the ends keep differing after the middle cut", () => {
    expect(deviceName("Bospark noordoost — 6.2 km", 6200)).not.toBe(
      deviceName("Bospark zuidwest — 6.2 km", 6200),
    );
  });

  it("never depends on other tours: same place and distance give the same name", () => {
    // A watch tells such courses apart by the course's own id, so the name
    // can stay a function of the tour and never change because of another.
    expect(deviceName("Ede 17c 7km", 7000)).toBe("Ede 7.0k");
    expect(deviceName("Ede 20c 7km", 7000)).toBe("Ede 7.0k");
  });
});

describe("device tour labels (FR-D2: the full name to list)", () => {
  it("keeps the whole place, without stats or distance", () => {
    expect(deviceLabel("Bospark noordoost — 6.2 km · 20 caches")).toBe(
      "Bospark noordoost",
    );
    expect(deviceLabel("Adventure Lab day walk 6 dec")).toBe(
      "Adventure Lab day walk 6 dec",
    );
    expect(deviceLabel("8.3 km · 12 caches")).toBe("8.3 km · 12 caches");
  });

  it("cuts a very long place in the middle, within the label limit", () => {
    const l = deviceLabel("x".repeat(30) + " " + "y".repeat(30));
    expect(l.length).toBeLessThanOrEqual(Devices.DEVICE_LABEL_MAX);
    expect(l).toMatch(/^x+…y+$/);
  });
});
