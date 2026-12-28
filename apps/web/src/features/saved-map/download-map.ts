// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { BoundingBox } from "@gctp/shared/geo";
import type { MapTiles } from "../../lib/saved-map-store.js";
import { tilesOf } from "./map-area.js";

/**
 * OpenFreeMap allows saving a map for offline use within these limits, each
 * download started by the user (https://openfreemap.org/tos/, read 2026-12-28).
 */
const MAX_TILES = 3_000;
const MAX_BYTES = 50_000_000;
const AT_A_TIME = 4;

/** Names the newest version of the map, and where its tiles are. */
const TILE_SOURCE = "https://tiles.openfreemap.org/planet";

/**
 * Give up when nothing at all arrives for this long. Not a limit on the whole
 * download: on a slow connection that may take minutes.
 */
const SILENCE_MS = 20_000;

export class MapTooLargeError extends Error {}

/**
 * Fetch the map of an area. Throws `MapTooLargeError`, or anything else when it
 * didn't work or `signal` stopped it. Trying again is quick: what arrived is
 * still in the browser's own cache.
 */
export async function downloadMap(
  area: BoundingBox,
  signal: AbortSignal,
  onProgress: (part: number) => void,
): Promise<{ tiles: MapTiles; bytes: number }> {
  const names = tilesOf(area, MAX_TILES);
  if (!names) throw new MapTooLargeError();

  const stop = new AbortController();
  const onAbort = () => stop.abort(signal.reason);
  if (signal.aborted) onAbort();
  signal.addEventListener("abort", onAbort);
  let silence: ReturnType<typeof setTimeout> | undefined;
  const heard = () => {
    clearTimeout(silence);
    silence = setTimeout(
      () => stop.abort(new Error("The map server is silent")),
      SILENCE_MS,
    );
  };

  let bytes = 0;
  /** Null when the server has no such thing. */
  const load = async (url: string): Promise<ArrayBuffer | null> => {
    const res = await fetch(url, { signal: stop.signal });
    heard();
    if (res.status === 404 || res.status === 204) return null;
    if (!res.ok) throw new Error(`Map: ${res.status}`);
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    const reader = res.body?.getReader();
    for (;;) {
      const chunk = await reader?.read();
      if (!chunk || chunk.done) break;
      heard();
      chunks.push(chunk.value as Uint8Array<ArrayBuffer>);
      bytes += chunk.value.byteLength;
      if (bytes > MAX_BYTES) throw new MapTooLargeError();
    }
    return new Blob(chunks).arrayBuffer();
  };

  try {
    heard();
    const about = await load(TILE_SOURCE);
    const template = (
      JSON.parse(new TextDecoder().decode(about ?? undefined)) as {
        tiles: string[];
      }
    ).tiles[0]!;
    const tiles: MapTiles = new Map();
    bytes = 0;
    let next = 0;
    const work = async () => {
      while (next < names.length) {
        const name = names[next++]!;
        const [z, x, y] = name.split("/") as [string, string, string];
        const data = await load(
          template.replace("{z}", z).replace("{x}", x).replace("{y}", y),
        );
        tiles.set(name, data ?? new ArrayBuffer(0));
        onProgress(tiles.size / names.length);
      }
    };
    await Promise.all(Array.from({ length: AT_A_TIME }, work));
    // Every tile missing is a fault of the server, not a map of nothing.
    if (bytes === 0) throw new Error("The map is empty");
    return { tiles, bytes };
  } catch (error) {
    stop.abort(error); // the other requests
    throw error;
  } finally {
    clearTimeout(silence);
    signal.removeEventListener("abort", onAbort);
  }
}
