// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConfigService } from "@nestjs/config";
import { HttpOsrmClient } from "./osrm.client.js";

const config = {
  get: (k: string) => (k === "OSRM_URL" ? "http://osrm:5000" : undefined),
} as unknown as ConfigService;

afterEach(() => vi.unstubAllGlobals());

describe("HttpOsrmClient.table — sources / destinations (ADR-0040)", () => {
  it("asks OSRM for just those rows and columns and maps them back", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: "Ok",
        // 1 source × 2 destinations, as OSRM returns for sources=0&destinations=1;2
        distances: [[100, null]],
        durations: [[72, null]],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new HttpOsrmClient(config);

    const res = await client.table(
      [
        [5.1, 52.1],
        [5.2, 52.1],
        [5.3, 52.1],
      ],
      "foot",
      { sources: [0], destinations: [1, 2] },
    );

    const url = String(fetchMock.mock.calls[0]![0]);
    expect(url).toContain("sources=0");
    expect(url).toContain("destinations=1;2");
    expect(res).toEqual([[{ meters: 100, seconds: 72 }, null]]);
  });
});

// Repro (2026-12-13 tour report): the cache at stop #7 lies 253 m from the
// nearest mapped way. OSRM measures between the points where it joins each
// coordinate to the network, so it called the two caches 28 m apart (both
// joined the same bit of road) while they are 257 m apart in a straight line.
// The planner then merged them into one stop and drew a straight line across
// a field as if it were a path.
const STOP_6: [number, number] = [5.003183, 52.00975];
const STOP_7: [number, number] = [5.004317, 52.01195];
const SNAPPED_6: [number, number] = [5.003183, 52.009749];
const SNAPPED_7: [number, number] = [5.002895, 52.009854];

describe("off-path stretches count as walking (ADR-0051)", () => {
  it("table adds the distance from each coordinate to the network", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          code: "Ok",
          distances: [[0, 28.4]],
          durations: [[0, 20.3]],
          sources: [{ distance: 0.11, location: SNAPPED_6 }],
          destinations: [
            { distance: 0.11, location: SNAPPED_6 },
            { distance: 252.9, location: SNAPPED_7 },
          ],
        }),
      }),
    );
    const client = new HttpOsrmClient(config);
    const [[self, toSeven]] = await client.table([STOP_6, STOP_7], "foot", {
      sources: [0],
    });
    expect(self).toEqual({ meters: 0, seconds: 0 });
    // 28.4 on the network + 0.11 + 252.9 off it — never less than the
    // 257 m straight line.
    expect(toSeven!.meters).toBeCloseTo(281.41, 1);
    expect(toSeven!.seconds).toBeGreaterThan(20.3 + 252.9 / 1.5);
  });

  it("route ends at the cache and marks the stretch off the network", async () => {
    const roadGeometry = [SNAPPED_6, [5.00303, 52.0098], SNAPPED_7];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          code: "Ok",
          routes: [
            {
              distance: 28.4,
              duration: 20.3,
              geometry: { type: "LineString", coordinates: roadGeometry },
            },
          ],
          waypoints: [
            { distance: 0.11, location: SNAPPED_6 },
            { distance: 252.9, location: SNAPPED_7 },
          ],
        }),
      }),
    );
    const client = new HttpOsrmClient(config);
    const leg = await client.route(STOP_6, STOP_7, "foot");
    const coords = leg!.geometry.coordinates;
    expect(coords[coords.length - 1]).toEqual(STOP_7);
    expect(leg!.meters).toBeCloseTo(281.41, 1);
    // The last segment (snapped point → cache) is not on a mapped way; the
    // 0.11 m at the start is too short to draw.
    expect(leg!.offPath).toEqual([[coords.length - 2, coords.length - 1]]);
  });

  it("caches closer to each other than to any path get a direct off-path leg", async () => {
    // Two Adventure Lab stages 30 m apart in a meadow, both 250 m from the
    // road: walking 500 m to the road and back is not the plan.
    const a: [number, number] = [5.0043, 52.01195];
    const b: [number, number] = [5.0047, 52.01195];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          code: "Ok",
          routes: [
            {
              distance: 3,
              duration: 2,
              geometry: {
                type: "LineString",
                coordinates: [SNAPPED_7, SNAPPED_7],
              },
            },
          ],
          waypoints: [
            { distance: 250, location: SNAPPED_7 },
            { distance: 260, location: SNAPPED_7 },
          ],
        }),
      }),
    );
    const leg = await new HttpOsrmClient(config).route(a, b, "foot");
    expect(leg!.geometry.coordinates).toEqual([a, b]);
    expect(leg!.meters).toBeGreaterThan(25);
    expect(leg!.meters).toBeLessThan(30);
    expect(leg!.offPath).toEqual([[0, 1]]);
  });
});

describe("HttpOsrmClient — OSRM drops the connection", () => {
  async function serverDropping(dropFirst: number) {
    const { createServer } = await import("node:http");
    let seen = 0;
    const server = createServer((req, res) => {
      seen += 1;
      if (seen <= dropFirst) {
        // What the precompute saw on UAT: the socket closes with no response.
        req.socket.destroy();
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          code: "Ok",
          distances: [[0, 100]],
          durations: [[0, 72]],
        }),
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const client = new HttpOsrmClient({
      get: (k: string) =>
        k === "OSRM_URL" ? `http://127.0.0.1:${port}` : undefined,
    } as unknown as ConfigService);
    return { client, server, requests: () => seen };
  }

  const coords: [number, number][] = [
    [5.1, 52.1],
    [5.2, 52.1],
  ];

  it("retries once when the connection closes without a response", async () => {
    const { client, server, requests } = await serverDropping(1);
    try {
      const res = await client.table(coords, "foot", { sources: [0] });
      expect(res[0]![1]).toMatchObject({ meters: 100, seconds: 72 });
      expect(requests()).toBe(2);
    } finally {
      server.close();
    }
  });

  it("gives up when the retry is dropped too", async () => {
    const { client, server, requests } = await serverDropping(5);
    try {
      await expect(
        client.table(coords, "foot", { sources: [0] }),
      ).rejects.toThrow(/other side closed/);
      expect(requests()).toBe(2);
    } finally {
      server.close();
    }
  });
});

describe("HttpOsrmClient — OSRM's per-connection request limit", () => {
  it("opens a new connection before OSRM's limit, so no request is cut off", async () => {
    // osrm-routed serves 512 requests per connection, then closes it while
    // its last response still says keep-alive; the next request sent on that
    // socket is reset. This server does the same after 5.
    const { createServer } = await import("node:http");
    const perSocket = new Map<object, number>();
    let maxSeen = 0;
    const server = createServer((req, res) => {
      const n = (perSocket.get(req.socket) ?? 0) + 1;
      perSocket.set(req.socket, n);
      maxSeen = Math.max(maxSeen, n);
      res.setHeader("content-type", "application/json");
      res.setHeader("connection", "keep-alive");
      res.end(
        JSON.stringify({
          code: "Ok",
          distances: [[0, 1]],
          durations: [[0, 1]],
        }),
        () => {
          if (n >= 5) req.socket.destroy();
        },
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const client = new HttpOsrmClient({
      get: (k: string) =>
        k === "OSRM_URL"
          ? `http://127.0.0.1:${port}`
          : k === "OSRM_REQUESTS_PER_CONNECTION"
            ? "4"
            : undefined,
    } as unknown as ConfigService);
    try {
      const coords: [number, number][] = [
        [5.1, 52.1],
        [5.2, 52.1],
      ];
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          for (let i = 0; i < 25; i += 1) {
            await client.table(coords, "foot", { sources: [0] });
          }
        }),
      );
      expect(maxSeen).toBeLessThanOrEqual(4);
    } finally {
      server.close();
    }
  });
});
