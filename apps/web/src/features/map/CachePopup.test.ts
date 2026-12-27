// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { dropReasonCopy } from "./CachePopup.js";

describe("dropReasonCopy", () => {
  it("blames the distance budget with a metres hint for `budget`", () => {
    expect(dropReasonCopy("budget", 247.3)).toBe(
      "Skipped to stay within your distance budget (raising your budget by ~247 m would fit it).",
    );
  });

  // Regression: time-budget cuts were shown as distance-budget cuts with a
  // metres hint, while the distance budget had kilometres to spare.
  it("blames the time available with a minutes hint for `time`", () => {
    const copy = dropReasonCopy("time", null, 8);
    expect(copy).toBe(
      "Skipped to fit your time available (~8 min more would fit it).",
    );
    expect(copy).not.toMatch(/distance/);
  });

  it("names the limit, also for a cache that is no Adventure Lab", () => {
    expect(dropReasonCopy("candidate-cap")).toBe(
      "Skipped: a tour holds up to 50 caches.",
    );
  });

  it("omits the hint when no minutes are known", () => {
    expect(dropReasonCopy("time")).toBe("Skipped to fit your time available.");
  });
});
