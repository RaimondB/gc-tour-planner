// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Devices, Gpx } from "@gctp/shared";

/** One tour cache as the device's geocache file carries it (FR-D2.6). */
export interface DeviceGpxCache {
  /** Our row id, as the `groundspeak:cache` id. */
  id: number;
  code: string;
  name: string;
  /** Our type (CacheType, or a stored snapshot string). */
  type: string;
  lat: number;
  lon: number;
  /** `null` when unknown (a cache only left in the tour's snapshot). */
  difficulty: number | null;
  terrain: number | null;
  size: string | null;
  found: boolean;
  archived: boolean;
  disabled: boolean;
  /** Plain text; `null` for none (or when the device asked for no hints). */
  hint: string | null;
}

// XML 1.0 has no place for most control characters; drop them with the escapes.
// eslint-disable-next-line no-control-regex
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g;

function esc(s: string): string {
  return s.replace(NOT_XML, "").replace(/[&<>"']/g, (c) => {
    switch (c) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&apos;";
    }
  });
}

/** One line, at most DEVICE_HINT_MAX characters (a longer hint ends in `…`). */
export function deviceHint(hint: string): string {
  const line = hint.replace(/\s+/g, " ").trim();
  const chars = [...line];
  return chars.length <= Devices.DEVICE_HINT_MAX
    ? line
    : `${chars
        .slice(0, Devices.DEVICE_HINT_MAX - 1)
        .join("")
        .trimEnd()}…`;
}

function wpt(c: DeviceGpxCache): string {
  const type = Gpx.groundspeakType(c.type);
  const name = esc(c.name);
  const gs = [
    `<groundspeak:name>${name}</groundspeak:name>`,
    `<groundspeak:type>${esc(type)}</groundspeak:type>`,
    `<groundspeak:container>${esc(c.size ?? "Not chosen")}</groundspeak:container>`,
  ];
  if (c.difficulty !== null)
    gs.push(`<groundspeak:difficulty>${c.difficulty}</groundspeak:difficulty>`);
  if (c.terrain !== null)
    gs.push(`<groundspeak:terrain>${c.terrain}</groundspeak:terrain>`);
  const hint = c.hint === null ? "" : deviceHint(c.hint);
  if (hint)
    gs.push(
      `<groundspeak:encoded_hints>${esc(hint)}</groundspeak:encoded_hints>`,
    );
  const available = c.archived || c.disabled ? "False" : "True";
  const archived = c.archived ? "True" : "False";
  return (
    `<wpt lat="${c.lat.toFixed(6)}" lon="${c.lon.toFixed(6)}">` +
    `<name>${esc(c.code)}</name><desc>${name}</desc>` +
    `<sym>${c.found ? "Geocache Found" : "Geocache"}</sym>` +
    `<type>Geocache|${esc(type)}</type>` +
    `<groundspeak:cache id="${c.id}" available="${available}" archived="${archived}">` +
    gs.join("") +
    `</groundspeak:cache></wpt>`
  );
}

/**
 * A tour's caches as a compact pocket-query-style GPX 1.0 (FR-D2.6, ADR-0059):
 * name, type, size, D/T, found state and hint (one line, cut at
 * DEVICE_HINT_MAX) per cache, nothing else — no descriptions or logs. A GPS
 * handheld that takes a GPX download stores these as real geocaches.
 */
export function cacheGpx(
  title: string,
  caches: readonly DeviceGpxCache[],
): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.0" creator="GCTP" xmlns="http://www.topografix.com/GPX/1/0" xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">',
    `<name>${esc(title)}</name>`,
    ...caches.map(wpt),
    "</gpx>",
    "",
  ].join("\n");
}
