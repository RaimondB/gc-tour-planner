// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type * as maplibregl from "maplibre-gl";

interface IdleOpts {
  /**
   * When true, always wait for the NEXT `idle` event (capped by `timeoutMs`).
   * Use after kicking off a camera move (e.g. fitBounds on open) so the
   * snapshot reflects the settled view, not the frame before the move.
   */
  awaitNextIdle?: boolean;
  timeoutMs?: number;
}

/**
 * True once the map has settled (tiles + layers loaded, no animation); false
 * when it doesn't in time, or a part of it fails meanwhile.
 */
function waitUntilIdle(
  map: maplibregl.Map,
  { awaitNextIdle = false, timeoutMs = 4000 }: IdleOpts,
): Promise<boolean> {
  if (
    !awaitNextIdle &&
    map.loaded() &&
    map.areTilesLoaded() &&
    !map.isMoving()
  ) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const finish = (settled: boolean): void => {
      map.off("idle", onIdle);
      map.off("error", onError);
      clearTimeout(timer);
      resolve(settled);
    };
    const onIdle = (): void => finish(true);
    const onError = (): void => finish(false);
    const timer = setTimeout(onError, timeoutMs);
    map.on("idle", onIdle);
    map.on("error", onError);
  });
}

/**
 * Capture a WebP snapshot of the current map (basemap + drawn overlays) for a
 * saved tour's list thumbnail (FR-W4). Returns null — never
 * throws — when capture isn't possible, so callers treat it as best-effort:
 *
 *  - The background isn't complete in time: no image is better than one with
 *    holes, which would stay.
 *  - `toBlob` throws `SecurityError` if the WebGL canvas is tainted by a tile
 *    source that didn't send CORS headers (the prod style host must, or the
 *    snapshot is simply skipped and the tour still saves).
 *  - `onlyIf`, asked just before taking the picture, says no.
 *  - requires `preserveDrawingBuffer: true` on the map (set in MapView).
 */
export async function captureMapSnapshot(
  map: maplibregl.Map,
  {
    onlyIf = () => true,
    ...idle
  }: IdleOpts & {
    onlyIf?: () => boolean;
  } = {},
): Promise<Blob | null> {
  try {
    if (!(await waitUntilIdle(map, idle)) || !onlyIf()) return null;
    return await new Promise<Blob | null>((resolve) => {
      try {
        map.getCanvas().toBlob((blob) => resolve(blob), "image/webp", 0.72);
      } catch {
        resolve(null);
      }
    });
  } catch {
    return null;
  }
}
