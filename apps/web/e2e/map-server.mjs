// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// OpenFreeMap as the browser tests and `check:pwa-account` see it: every tile is
// water all over. So nothing of it depends on the real server, and the saved map
// can be told from the usual one by its color.

export const TILE_SOURCE = "https://tiles.openfreemap.org/planet";
export const TILES = /^https:\/\/tiles\.openfreemap\.org\/test\//;
/** The style's water: `saved-map-water` in saved-map-layers.json. */
export const WATER = [158, 189, 255];

const varint = (n) => {
  const out = [];
  for (; n > 127; n = Math.floor(n / 128)) out.push(n % 128 | 128);
  return [...out, n];
};
const field = (n, bytes) => [
  ...varint(n * 8 + 2),
  ...varint(bytes.length),
  ...bytes,
];
const number = (n, value) => [...varint(n * 8), ...varint(value)];
const text = (value) => [...Buffer.from(value)];
const zigzag = (n) => (n < 0 ? -2 * n - 1 : 2 * n);

/** A vector tile with one layer, "water", that covers all of it. */
const SIZE = 4096;
const square = [
  [9, 0, 0], // move to 0,0
  [26, SIZE, 0, 0, SIZE, -SIZE, 0], // three lines, each from the last point
  [15], // close
].flatMap(([command, ...steps]) => [command, ...steps.map(zigzag)]);
const polygon = [...number(3, 3), ...field(4, square.flatMap(varint))];
export const WATER_TILE = Buffer.from(
  field(3, [
    ...number(15, 2), // version
    ...field(1, text("water")),
    ...field(2, polygon),
    ...number(5, SIZE),
  ]),
);

const headers = { "Access-Control-Allow-Origin": "*" };

/** Answer for OpenFreeMap; `tile` can answer some tiles in another way. */
export async function serveMap(context, tile = (route) => sendTile(route)) {
  await context.route(TILE_SOURCE, (r) =>
    r.fulfill({
      headers,
      json: {
        tiles: ["https://tiles.openfreemap.org/test/{z}/{x}/{y}.pbf"],
      },
    }),
  );
  await context.route(TILES, tile);
}

export const sendTile = (route) =>
  route.fulfill({
    headers,
    contentType: "application/x-protobuf",
    body: WATER_TILE,
  });

/** What part of the canvas has the color of the saved map's water. */
export const partWater = (page) =>
  page.evaluate((water) => {
    const canvas = document.querySelector(".maplibregl-canvas");
    const gl = canvas?.getContext("webgl2");
    if (!gl) return 0;
    const px = new Uint8Array(canvas.width * canvas.height * 4);
    gl.readPixels(
      0,
      0,
      canvas.width,
      canvas.height,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      px,
    );
    let blue = 0;
    for (let at = 0; at < px.length; at += 4)
      if (water.every((c, i) => Math.abs(px[at + i] - c) < 3)) blue += 1;
    return blue / (px.length / 4);
  }, WATER);
