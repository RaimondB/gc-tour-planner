// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type * as maplibregl from "maplibre-gl";

/**
 * A time limit on the map's fonts, for any style (FR-W3). MapLibre holds back a
 * route and its stops until their numbers and arrows have letters, and never
 * gives up on a font that doesn't answer. When a font fails, it draws the
 * letters on the device.
 */
export const FONT_PROTOCOL = "gctp-font";

const LIMIT_MS = 5_000;
/** After a font took too long, until one arrives: not 5 s again for each map. */
const NEXT_LIMIT_MS = 1_000;
let limitMs = LIMIT_MS;

/** For `transformRequest`: sends the fonts, and only those, to `loadFont`. */
export const viaFontLimit: maplibregl.RequestTransformFunction = (url, type) =>
  type === "Glyphs" ? { url: `${FONT_PROTOCOL}://${url}` } : undefined;

/** For `addProtocol`. */
export const loadFont: maplibregl.AddProtocolAction = async ({ url }) => {
  const limit = new AbortController();
  const timer = setTimeout(() => {
    limitMs = NEXT_LIMIT_MS;
    limit.abort();
  }, limitMs);
  try {
    const res = await fetch(url.slice(`${FONT_PROTOCOL}://`.length), {
      signal: limit.signal,
    });
    if (!res.ok) throw new Error(`Map font: ${res.status}`);
    const data = await res.arrayBuffer();
    limitMs = LIMIT_MS;
    return { data };
  } finally {
    clearTimeout(timer);
  }
};
