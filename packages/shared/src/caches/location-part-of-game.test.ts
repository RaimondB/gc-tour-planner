// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { CACHE_TYPES, locationIsPartOfGame } from "./index.js";

describe("locationIsPartOfGame (ADR-0022 point 8)", () => {
  it("is true for mystery, multi, letterbox, Wherigo and other caches only", () => {
    expect(CACHE_TYPES.filter(locationIsPartOfGame)).toEqual([
      "Multi",
      "Mystery",
      "Letterbox",
      "Wherigo",
      "Other",
    ]);
  });

  it.each(["", "traditional", "Type of 2040", "constructor", "toString"])(
    "is true for a type it doesn't know: '%s'",
    (type) => {
      expect(locationIsPartOfGame(type)).toBe(true);
    },
  );
});
