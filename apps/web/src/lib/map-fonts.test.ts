// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as maplibregl from "maplibre-gl";
import type * as Fonts from "./map-fonts.js";

const FONT = "https://tiles.example.org/fonts/Bold/0-255.pbf";
const answer = vi.fn<typeof fetch>();
/** A connection too weak to answer: only giving up ends it. */
const hangs: typeof fetch = (_url, init) =>
  new Promise((_, reject) =>
    init!.signal!.addEventListener("abort", () =>
      reject(new DOMException("too long", "AbortError")),
    ),
  );

let fonts: typeof Fonts;
/** As MapLibre asks for a font. */
const load = async () => {
  const request = await fonts.viaFontLimit(
    FONT,
    "Glyphs" as maplibregl.ResourceType,
  );
  return fonts.loadFont(request!, new AbortController());
};
/** Whether a font that hangs has been given up after this long. */
async function givenUpAfter(ms: number): Promise<boolean> {
  let givenUp = false;
  const done = load().catch(() => (givenUp = true));
  await vi.advanceTimersByTimeAsync(ms);
  const result = givenUp;
  await vi.runAllTimersAsync();
  await done;
  return result;
}

describe("the time limit on the map's fonts", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", answer.mockReset());
    vi.resetModules();
    fonts = await import("./map-fonts.js");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("only takes the fonts", () => {
    for (const type of ["Tile", "Style", "SpriteImage"])
      expect(
        fonts.viaFontLimit(FONT, type as maplibregl.ResourceType),
      ).toBeUndefined();
  });

  it("passes on a font that arrives, from its own address", async () => {
    answer.mockResolvedValue(new Response(new Uint8Array([1, 2])));
    const { data } = await load();
    expect(new Uint8Array(data as ArrayBuffer)).toEqual(new Uint8Array([1, 2]));
    expect(answer.mock.calls[0]![0]).toBe(FONT);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fails for a font that isn't there", async () => {
    answer.mockResolvedValue(new Response("", { status: 404 }));
    await expect(load()).rejects.toThrow("404");
  });

  it("gives up after 5 seconds, then sooner until a font arrives", async () => {
    answer.mockImplementation(hangs);
    expect(await givenUpAfter(4_900)).toBe(false);
    expect(await givenUpAfter(1_100)).toBe(true);
    answer.mockResolvedValueOnce(new Response(new Uint8Array([1])));
    await load();
    expect(await givenUpAfter(4_900)).toBe(false);
  });
});
