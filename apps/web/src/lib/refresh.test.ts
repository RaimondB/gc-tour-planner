// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { cachesChanged } from "./refresh.js";

describe("cachesChanged", () => {
  const shown = [
    ["caches", { radiusM: 1000 }],
    ["cache-detail", 7],
    ["tour", "open"],
    ["tour", "opened-before"],
    ["tours"],
    ["tour-footprints"],
  ];
  const otherCache = ["cache-detail", 8];
  const unrelated = ["landuse"];

  function staleAfter(change: (qc: QueryClient) => void) {
    const qc = new QueryClient();
    for (const key of [...shown, otherCache, unrelated])
      qc.setQueryData(key, {});
    change(qc);
    return (key: unknown[]) => qc.getQueryState(key)?.isInvalidated;
  }

  it("after a find: refreshes every read that shows it, and nothing else", () => {
    const stale = staleAfter((qc) => cachesChanged(qc, 7));
    expect(shown.map(stale)).toEqual(shown.map(() => true));
    expect([otherCache, unrelated].map(stale)).toEqual([false, false]);
  });

  it("when any cache may have changed: also refreshes every cache's details", () => {
    const stale = staleAfter((qc) => cachesChanged(qc));
    expect([...shown, otherCache].map(stale)).toEqual(
      [...shown, otherCache].map(() => true),
    );
    expect(stale(unrelated)).toBe(false);
  });
});
