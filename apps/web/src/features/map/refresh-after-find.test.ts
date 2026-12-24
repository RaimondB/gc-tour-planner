// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { refreshAfterFind } from "./refresh-after-find.js";

describe("refreshAfterFind", () => {
  it("refreshes every read that shows finds, and nothing else", () => {
    const qc = new QueryClient();
    const shown = [
      ["caches", { radiusM: 1000 }],
      ["cache-detail", 7],
      ["tour", "open"],
      ["tour", "opened-before"],
      ["tours"],
      ["tour-footprints"],
    ];
    const other = [["cache-detail", 8], ["landuse"]];
    for (const key of [...shown, ...other]) qc.setQueryData(key, {});

    refreshAfterFind(qc, 7);

    const stale = (key: unknown[]) => qc.getQueryState(key)?.isInvalidated;
    expect(shown.map(stale)).toEqual(shown.map(() => true));
    expect(other.map(stale)).toEqual(other.map(() => false));
  });
});
