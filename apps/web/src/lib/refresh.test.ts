// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { cachesChanged } from "./refresh.js";

// The complete list, written out: each once, and nothing else.
describe("cachesChanged", () => {
  function refreshedBy(change: (qc: QueryClient) => void) {
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    change(qc);
    return invalidate.mock.calls;
  }

  it("after a find: refreshes every read that shows that cache", () => {
    expect(refreshedBy((qc) => cachesChanged(qc, 7))).toEqual([
      [{ queryKey: ["caches"] }],
      [{ queryKey: ["cache-detail", 7] }],
      [{ queryKey: ["tour"] }],
      [{ queryKey: ["tours"] }],
      [{ queryKey: ["tour-footprints"] }],
      [{ queryKey: ["tour-walks"] }],
    ]);
  });

  it("when any cache may have changed: refreshes every cache's details", () => {
    expect(refreshedBy((qc) => cachesChanged(qc))).toEqual([
      [{ queryKey: ["caches"] }],
      [{ queryKey: ["cache-detail"] }],
      [{ queryKey: ["tour"] }],
      [{ queryKey: ["tours"] }],
      [{ queryKey: ["tour-footprints"] }],
      [{ queryKey: ["tour-walks"] }],
    ]);
  });
});
