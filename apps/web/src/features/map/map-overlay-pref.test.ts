// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { beforeEach, describe, expect, it } from "vitest";
import { readMapOverlay, writeMapOverlay } from "./map-overlay-pref.js";

describe("map overlay preference", () => {
  beforeEach(() => localStorage.clear());

  it("defaults to no overlay", () => {
    expect(readMapOverlay()).toBe("none");
  });

  it("carries over the old data-age switch", () => {
    localStorage.setItem("gctp:show-data-age", "1");
    expect(readMapOverlay()).toBe("data-age");
  });

  it("remembers the choice and drops the old key", () => {
    localStorage.setItem("gctp:show-data-age", "1");
    writeMapOverlay("density");
    expect(readMapOverlay()).toBe("density");
    expect(localStorage.getItem("gctp:show-data-age")).toBeNull();
  });
});
