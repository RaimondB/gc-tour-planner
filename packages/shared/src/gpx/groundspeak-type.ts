// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { CacheType } from "../caches/index.js";

/**
 * Our cache type as a pocket query spells it (`<groundspeak:type>`), for GPX we
 * write: the inverse of `normalizeCacheType`, with two exceptions. An Adventure
 * Lab stage goes as `Virtual Cache`, because a GPS handheld drops a `Lab Cache`
 * entry (ADR-0059); `Other` (a type we don't know) goes as `Unknown Cache`, so
 * the cache still shows.
 */
export const GROUNDSPEAK_TYPE: Readonly<Record<CacheType, string>> = {
  Traditional: "Traditional Cache",
  Multi: "Multi-cache",
  Mystery: "Unknown Cache",
  Letterbox: "Letterbox Hybrid",
  EarthCache: "Earthcache",
  Event: "Event Cache",
  Virtual: "Virtual Cache",
  Webcam: "Webcam Cache",
  Wherigo: "Wherigo Cache",
  CITO: "Cache In Trash Out Event",
  "Adventure Lab": "Virtual Cache",
  Other: "Unknown Cache",
};

/** {@link GROUNDSPEAK_TYPE} for a stored type string, which may be outside the enum. */
export function groundspeakType(type: string): string {
  const t = CacheType.safeParse(type);
  return GROUNDSPEAK_TYPE[t.success ? t.data : "Other"];
}
