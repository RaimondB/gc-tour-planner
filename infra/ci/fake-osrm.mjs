// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Fake OSRM for the CI e2e job (ADR-0041): answers the three endpoints the
 * API's OsrmHttpClient calls, in OSRM's wire format, so the real client and
 * everything above it run unchanged. Routing is deliberately trivial — the
 * same model as the integration tests' in-process FakeOsrmClient: straight
 * lines, distance = haversine × 1.3, walking at 1.4 m/s, /nearest snaps to the
 * input point. Routing quality is covered by unit/integration tests; e2e checks
 * the flow across UI ↔ API ↔ DB ↔ routing.
 *
 *   GET /route/v1/foot/{lng,lat;lng,lat;...}   (alternatives → primary only)
 *   GET /table/v1/foot/{coords}?sources=&destinations=
 *   GET /nearest/v1/foot/{lng,lat}
 *
 * Usage: node infra/ci/fake-osrm.mjs   (PORT, default 5000)
 */

import { createServer } from "node:http";

const DETOUR = 1.3;
const WALK_MPS = 1.4;

function haversine([lng1, lat1], [lng2, lat2]) {
  const r = 6_371_008.8;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(a));
}

const walk = (a, b) => haversine(a, b) * DETOUR;

function parseCoords(s) {
  const coords = decodeURIComponent(s)
    .split(";")
    .map((p) => p.split(",").map(Number));
  return coords.every((c) => c.length === 2 && c.every(Number.isFinite))
    ? coords
    : null;
}

const indexList = (v, n) =>
  v ? v.split(";").map(Number) : Array.from({ length: n }, (_, i) => i);

function route(coords) {
  let distance = 0;
  for (let i = 1; i < coords.length; i++)
    distance += walk(coords[i - 1], coords[i]);
  return {
    code: "Ok",
    routes: [
      {
        distance,
        duration: distance / WALK_MPS,
        geometry: { type: "LineString", coordinates: coords },
      },
    ],
  };
}

function table(coords, query) {
  const rows = indexList(query.get("sources"), coords.length);
  const cols = indexList(query.get("destinations"), coords.length);
  const distances = rows.map((i) =>
    cols.map((j) => walk(coords[i], coords[j])),
  );
  return {
    code: "Ok",
    distances,
    durations: distances.map((row) => row.map((d) => d / WALK_MPS)),
  };
}

const nearest = ([point]) => ({
  code: "Ok",
  waypoints: [{ location: point, distance: 0, name: "Fake road" }],
});

const HANDLERS = { route, table, nearest };

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://fake-osrm");
  const [, service, , profile, coordPart] = url.pathname.split("/");
  const handler = HANDLERS[service];
  const coords = coordPart ? parseCoords(coordPart) : null;
  const send = (status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (!handler || profile !== "foot" || !coords)
    return send(400, {
      code: "InvalidUrl",
      message: `unsupported ${url.pathname}`,
    });
  send(200, handler(coords, url.searchParams));
});

const port = Number(process.env.PORT ?? 5000);
server.listen(port, () => console.log(`[fake-osrm] listening on :${port}`));
