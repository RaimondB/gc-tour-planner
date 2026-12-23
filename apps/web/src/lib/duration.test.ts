// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { formatMinutes, walkingMinutes } from "./duration.js";

describe("formatMinutes", () => {
  it("formats minutes and hours", () => {
    expect(formatMinutes(0)).toBe("0 min");
    expect(formatMinutes(45.4)).toBe("45 min");
    expect(formatMinutes(60)).toBe("1 h");
    expect(formatMinutes(65)).toBe("1 h 5 min");
  });

  it("rounds before splitting, so it never shows 60 minutes", () => {
    expect(formatMinutes(119.6)).toBe("2 h");
    expect(formatMinutes(59.7)).toBe("1 h");
  });

  it("shows a dash for an unknown time", () => {
    expect(formatMinutes(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatMinutes(Number.NaN)).toBe("—");
    expect(formatMinutes(-1)).toBe("—");
  });
});

describe("walkingMinutes", () => {
  it("uses the given pace", () => {
    expect(walkingMinutes(5000, 5)).toBe(60);
    expect(walkingMinutes(3000, 4)).toBe(45);
  });

  it("is unknown without a pace", () => {
    expect(walkingMinutes(1000, 0)).toBe(Number.POSITIVE_INFINITY);
  });
});
