// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_CACHES_BY_IDS } from "@gctp/shared/caches";
import { listCachesByIds } from "./api.js";

afterEach(() => vi.unstubAllGlobals());

/** A server that knows every cache and refuses too many ids at once. */
function serve() {
  const asked: number[][] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const ids = new URL(url, "http://test").searchParams
      .get("ids")!
      .split(",")
      .map(Number);
    asked.push(ids);
    if (ids.length > MAX_CACHES_BY_IDS)
      return new Response("{}", { status: 400 });
    const caches = ids.map((id) => ({
      id,
      code: `GCTEST${id}`,
      name: `Test cache ${id}`,
      type: "Traditional",
      location: { type: "Point", coordinates: [5, 52] },
      foundByMe: false,
      solved: false,
      disabled: false,
      requiresTool: false,
      parkingPoints: [],
    }));
    return new Response(JSON.stringify({ caches }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  return asked;
}

describe("listCachesByIds", () => {
  it("gets more caches than one request may ask for, in parts", async () => {
    const asked = serve();
    const ids = Array.from(
      { length: 2 * MAX_CACHES_BY_IDS + 1 },
      (_, i) => i + 1,
    );
    const { caches } = await listCachesByIds(ids);
    expect(caches.map((c) => c.id)).toEqual(ids);
    expect(asked.map((part) => part.length)).toEqual([
      MAX_CACHES_BY_IDS,
      MAX_CACHES_BY_IDS,
      1,
    ]);
  });

  it("asks once for as many as fit", async () => {
    const asked = serve();
    await listCachesByIds(
      Array.from({ length: MAX_CACHES_BY_IDS }, (_, i) => i + 1),
    );
    expect(asked).toHaveLength(1);
  });
});
