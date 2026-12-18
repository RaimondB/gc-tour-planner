// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { RegionRequestInput, regionName } from "./index.js";

const ok = {
  email: "walker@example.org",
  consent: true,
  lat: 50.9,
  lon: 4.4,
  radiusKm: 20,
};

describe("region request wire shape (FR-R2)", () => {
  it("accepts a circle 10–100 km across with an email and consent", () => {
    expect(RegionRequestInput.parse(ok)).toMatchObject(ok);
    expect(RegionRequestInput.safeParse({ ...ok, radiusKm: 5 }).success).toBe(
      true,
    );
    expect(RegionRequestInput.safeParse({ ...ok, radiusKm: 50 }).success).toBe(
      true,
    );
  });

  it("refuses a circle more than 100 km across, or under 10 km", () => {
    expect(
      RegionRequestInput.safeParse({ ...ok, radiusKm: 50.1 }).success,
    ).toBe(false);
    expect(RegionRequestInput.safeParse({ ...ok, radiusKm: 4.9 }).success).toBe(
      false,
    );
  });

  it("needs an email and the consent box ticked", () => {
    const { email: _e, ...noEmail } = ok;
    expect(RegionRequestInput.safeParse(noEmail).success).toBe(false);
    expect(RegionRequestInput.safeParse({ ...ok, email: "nope" }).success).toBe(
      false,
    );
    expect(
      RegionRequestInput.safeParse({ ...ok, consent: false }).success,
    ).toBe(false);
  });

  it("refuses a position off the globe", () => {
    expect(RegionRequestInput.safeParse({ ...ok, lat: 91 }).success).toBe(
      false,
    );
    expect(RegionRequestInput.safeParse({ ...ok, lon: -181 }).success).toBe(
      false,
    );
  });
});

describe("regionName", () => {
  it("names a region after the last part of its extract path", () => {
    expect(regionName("europe/netherlands")).toBe("Netherlands");
    expect(regionName("europe/germany/nordrhein-westfalen")).toBe(
      "Nordrhein Westfalen",
    );
  });
});
