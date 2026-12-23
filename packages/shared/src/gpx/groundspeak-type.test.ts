// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { CACHE_TYPES } from "../caches/index.js";
import { GROUNDSPEAK_TYPE, groundspeakType } from "./groundspeak-type.js";
import { normalizeCacheType } from "./parse.js";

describe("GROUNDSPEAK_TYPE", () => {
  it("reads back as the same type, except Adventure Lab and Other", () => {
    for (const t of CACHE_TYPES) {
      const back = normalizeCacheType(GROUNDSPEAK_TYPE[t]);
      if (t === "Adventure Lab") expect(back).toBe("Virtual");
      else if (t === "Other") expect(back).toBe("Mystery");
      else expect(back, t).toBe(t);
    }
  });

  it("never writes Lab Cache, which a GPS handheld drops", () => {
    expect(Object.values(GROUNDSPEAK_TYPE)).not.toContain("Lab Cache");
  });

  it("maps a stored type outside the enum as Other", () => {
    expect(groundspeakType("Project APE")).toBe("Unknown Cache");
    expect(groundspeakType("Multi")).toBe("Multi-cache");
  });
});
