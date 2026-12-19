// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { tourNeedsUpdate } from "@gctp/shared/tours";
import {
  deadCachesLabel,
  disabledCachesLabel,
  unavailableById,
} from "./unavailable-caches.js";

describe("unavailable tour caches (ADR-0056)", () => {
  const archived = { id: 1, status: "archived" as const };
  const missing = { id: 2, status: "missing" as const };
  const disabled = { id: 3, status: "disabled" as const };

  it("labels archived and gone caches, and disabled ones apart", () => {
    expect(deadCachesLabel([])).toBeNull();
    expect(deadCachesLabel([archived])).toBe("1 cache archived");
    expect(deadCachesLabel([missing, { id: 4, status: "missing" }])).toBe(
      "2 caches gone from your data",
    );
    expect(deadCachesLabel([archived, missing, disabled])).toBe(
      "1 cache archived, 1 gone",
    );
    expect(deadCachesLabel([disabled])).toBeNull();
    const probably = { id: 5, status: "probably-archived" as const };
    expect(deadCachesLabel([probably])).toBe("1 cache probably archived");
    expect(deadCachesLabel([archived, probably, missing])).toBe(
      "1 cache archived, 1 probably archived, 1 gone",
    );
    expect(disabledCachesLabel([archived, disabled])).toBe(
      "1 cache temporarily disabled",
    );
    expect(unavailableById([archived]).get(1)).toBe("archived");
  });

  it("only an unwalked tour with archived or gone caches needs an update", () => {
    expect(
      tourNeedsUpdate({ walkCount: 0, unavailableCaches: [archived] }),
    ).toBe(true);
    expect(
      tourNeedsUpdate({ walkCount: 0, unavailableCaches: [missing] }),
    ).toBe(true);
    expect(
      tourNeedsUpdate({ walkCount: 1, unavailableCaches: [archived] }),
    ).toBe(false);
    expect(
      tourNeedsUpdate({ walkCount: 0, unavailableCaches: [disabled] }),
    ).toBe(false);
  });
});
