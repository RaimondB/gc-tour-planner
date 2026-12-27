// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Made-up GPX files of any size, shaped like a Pocket Query: attributes, a
// description, a hint and logs per cache.

export interface LargeGpxOptions {
  caches: number;
  /** Extra waypoints, spread over the caches. */
  waypoints?: number;
  /** Bytes of description per cache. */
  descriptionBytes?: number;
  /** The first characters of every cache code; keeps two files apart. */
  prefix?: string;
  /** `<gpx><time>`. */
  exportedAt?: string;
  /** Moves every cache this many degrees north. */
  shift?: number;
  /** A "My Finds" file. */
  myFinds?: boolean;
}

const LOREM =
  "Bring a pen. The container is small and the path can be muddy after rain. ";

/** The code of cache `i`: `GC` + 6 characters. */
export function cacheCode(i: number, prefix = "A"): string {
  return `GC${prefix}${i.toString(36).toUpperCase().padStart(5, "0")}`;
}

export function largeGpx({
  caches,
  waypoints = 0,
  descriptionBytes = 200,
  prefix = "A",
  exportedAt = "2026-05-24T08:00:00Z",
  shift = 0,
  myFinds = false,
}: LargeGpxOptions): string {
  const description = LOREM.repeat(
    Math.ceil(descriptionBytes / LOREM.length),
  ).slice(0, descriptionBytes);
  const out = [
    `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0" xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1" version="1.0" creator="made up">
<name>${myFinds ? "My Finds Pocket Query" : "Made up"}</name>
<time>${exportedAt}</time>`,
  ];
  const at = (i: number): [string, string] => [
    (52 + shift + (i % 200) * 0.002).toFixed(5),
    (5 + Math.floor(i / 200) * 0.003).toFixed(5),
  ];
  for (let i = 0; i < caches; i++) {
    const [lat, lon] = at(i);
    const code = cacheCode(i, prefix);
    out.push(`<wpt lat="${lat}" lon="${lon}">
<name>${code}</name><sym>Geocache</sym><type>Geocache|Traditional Cache</type>
<groundspeak:cache id="${i + 1}" available="True" archived="False">
<groundspeak:name>Made up ${i}</groundspeak:name>
<groundspeak:type>Traditional Cache</groundspeak:type>
<groundspeak:container>Small</groundspeak:container>
<groundspeak:attributes>${[6, 7, 8, 13, 14, 24, 40, 41]
      .map(
        (id) =>
          `<groundspeak:attribute id="${id}" inc="1">a</groundspeak:attribute>`,
      )
      .join("")}</groundspeak:attributes>
<groundspeak:difficulty>1.5</groundspeak:difficulty>
<groundspeak:terrain>2</groundspeak:terrain>
<groundspeak:long_description html="True">${description}</groundspeak:long_description>
<groundspeak:encoded_hints>Under stone ${i}</groundspeak:encoded_hints>
</groundspeak:cache></wpt>`);
  }
  for (let i = 0; i < waypoints; i++) {
    const [lat, lon] = at(i);
    const parent = cacheCode(i % Math.max(1, caches), prefix).slice(2);
    out.push(
      `<wpt lat="${lat}" lon="${lon}"><name>PK${parent}</name><desc>Parking ${i}</desc><sym>Parking Area</sym></wpt>`,
    );
  }
  out.push("</gpx>");
  return out.join("\n");
}
