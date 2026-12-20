// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  StoredActivityStats,
  resolveVisitOutcome,
  outingStats,
  countsForTour,
  SEARCH_STOP_S,
  cleanTrack,
  compareLegs,
  computeTrackStats,
  detectStops,
  detectVisits,
  movingSpeed,
  parseGpxTrack,
  STATS_VERSION,
  thinTrack,
  trackFromFixes,
  trackMeters,
  TrackParseError,
  type TrackPoint,
} from "./index.js";

// Synthetic walk in open country (no real walk data in the repo, ADR-0044).
const ORIGIN: [number, number] = [5.0, 52.0];
/** Metres east/north of ORIGIN → [lng, lat]. */
const at = (e: number, n: number): [number, number] => [
  ORIGIN[0] + e / (111_320 * Math.cos((ORIGIN[1] * Math.PI) / 180)),
  ORIGIN[1] + n / 110_574,
];

/** A 1 Hz track: walk east at `mps`, pausing at the given metres for seconds. */
function walkEast(
  meters: number,
  mps: number,
  pauses: { atM: number; seconds: number; jitterM?: number }[] = [],
): TrackPoint[] {
  const pts: TrackPoint[] = [];
  let t = 0;
  let e = 0;
  const todo = [...pauses].sort((a, b) => a.atM - b.atM);
  while (e <= meters) {
    pts.push([t, ...at(e, 0)]);
    const pause = todo[0];
    if (pause && e >= pause.atM) {
      todo.shift();
      for (let s = 1; s <= pause.seconds; s += 1) {
        const j = pause.jitterM ?? 0;
        pts.push([t + s, ...at(e + (s % 2 ? j : -j), s % 3 ? j : 0)]);
      }
      t += pause.seconds;
    }
    t += 1;
    e += mps;
  }
  return pts;
}

const gpx = (pts: TrackPoint[], start = Date.UTC(2026, 11, 13, 9)) =>
  `<?xml version="1.0"?>
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">
  <rte><rtept lat="1" lon="1"/></rte>
  <trk><name>Morning walk</name><trkseg>
${pts
  .map(
    ([t, lng, lat]) =>
      `<trkpt lat="${lat}" lon="${lng}"><time>${new Date(start + t * 1000).toISOString()}</time></trkpt>`,
  )
  .join("\n")}
  </trkseg></trk>
</gpx>`;

describe("parseGpxTrack", () => {
  it("reads the timed track points, ignores routes, thins and rebases time", () => {
    const pts = walkEast(500, 1.25);
    const parsed = parseGpxTrack(gpx(pts));
    expect(parsed.name).toBe("Morning walk");
    expect(parsed.startedAt).toBe("2026-12-13T09:00:00.000Z");
    expect(parsed.points[0]![0]).toBe(0);
    // 1 Hz at 1.25 m/s keeps a point every 5 s (6.25 m < 10 m).
    expect(parsed.points.length).toBeGreaterThan(75);
    expect(parsed.points.length).toBeLessThan(110);
    expect(trackMeters(parsed.points)).toBeCloseTo(500, -1);
  });

  it("reads a ride from the track's type; anything else is a walk", () => {
    const pts = walkEast(500, 4);
    const typed = (type: string) =>
      gpx(pts).replace("<trkseg>", `<type>${type}</type><trkseg>`);
    expect(parseGpxTrack(gpx(pts)).sport).toBe("walking");
    expect(parseGpxTrack(typed("hiking")).sport).toBe("walking");
    for (const ride of ["cycling", "road_biking", "Mountain Bike", "Ride"])
      expect(parseGpxTrack(typed(ride)).sport).toBe("cycling");
  });

  it("rejects a course without times and a file without a track", () => {
    const course = `<gpx><trk><trkseg><trkpt lat="52" lon="5"/><trkpt lat="52.1" lon="5"/></trkseg></trk></gpx>`;
    expect(() => parseGpxTrack(course)).toThrow(/no timestamps/);
    expect(() =>
      parseGpxTrack(`<gpx><wpt lat="52" lon="5"><name>GC1</name></wpt></gpx>`),
    ).toThrow(TrackParseError);
    expect(() => parseGpxTrack("not xml at all")).toThrow(TrackParseError);
  });

  it("reads several segments as one walk in time order", () => {
    const a = walkEast(100, 1.25).slice(0, 40);
    const b = walkEast(100, 1.25)
      .slice(40)
      .map(([t, x, y]): TrackPoint => [t + 600, x, y]);
    const xml = gpx([...a, ...b]).replace(
      /(<trkpt[^\n]*\n){40}/,
      (m) => `${m}</trkseg><trkseg>\n`,
    );
    const parsed = parseGpxTrack(xml);
    const ts = parsed.points.map((p) => p[0]);
    expect([...ts].sort((x, y) => x - y)).toEqual(ts);
    expect(ts[ts.length - 1]).toBeGreaterThan(600);
  });
});

describe("cleanTrack", () => {
  it("drops a GPS spike in the middle", () => {
    const pts = walkEast(60, 1);
    pts[30] = [pts[30]![0], ...at(30, 400)];
    const cleaned = cleanTrack(pts);
    expect(cleaned).toHaveLength(pts.length - 1);
    expect(trackMeters(cleaned)).toBeCloseTo(60, 0);
  });

  it("drops the drifting first fix instead of the whole walk", () => {
    const pts = walkEast(60, 1);
    pts[0] = [0, ...at(-900, 300)];
    const cleaned = cleanTrack(pts);
    expect(cleaned).toHaveLength(pts.length - 1);
    expect(cleaned[0]).toEqual(pts[1]);
  });
});

describe("thinTrack", () => {
  it("keeps standing still at one point per 5 s and is idempotent", () => {
    const still: TrackPoint[] = Array.from({ length: 61 }, (_, t) => [
      t,
      ...at(0, 0),
    ]);
    const thin = thinTrack(still);
    expect(thin.map((p) => p[0])).toEqual([
      0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60,
    ]);
    expect(thinTrack(thin)).toEqual(thin);
  });
});

describe("detectVisits", () => {
  const cache = (id: number, e: number, n = 0) => ({ id, ...lngLat(e, n) });
  const lngLat = (e: number, n: number) => {
    const [lng, lat] = at(e, n);
    return { lng, lat };
  };

  it("times a search stop at a cache and marks a walk-by as passed", () => {
    const pts = walkEast(1000, 1.25, [{ atM: 300, seconds: 420, jitterM: 4 }]);
    const visits = detectVisits(pts, [
      cache(1, 300, 10),
      cache(2, 700, 35),
      cache(3, 700, 200),
    ]);
    expect(visits.map((v) => v.cacheId)).toEqual([1, 2]);
    const [stop, walkBy] = visits;
    expect(stop!.passed).toBe(false);
    // 420 s standing + 2·√(40²−10²)/1.25 ≈ 62 s walking through the circle.
    expect(stop!.leaveS - stop!.arriveS).toBeGreaterThan(470);
    expect(stop!.leaveS - stop!.arriveS).toBeLessThan(495);
    // 35 m off the line: inside for 2·√(40²−35²)/1.25 ≈ 31 s at most.
    expect(walkBy!.leaveS - walkBy!.arriveS).toBeLessThan(35);
  });

  it("merges stepping out of the circle while searching", () => {
    // Out 60 m and back during a 6-minute search.
    const pts: TrackPoint[] = [];
    for (let t = 0; t <= 600; t += 5) {
      const e = t < 120 || t > 180 ? 0 : 60;
      pts.push([t, ...at(e, 0)]);
    }
    const [v] = detectVisits(pts, [cache(9, 0)]);
    expect(v).toMatchObject({ arriveS: 0, leaveS: 600, passed: false });
  });

  it("keeps the longest stay when a loop passes the cache again", () => {
    const pts: TrackPoint[] = [];
    for (let t = 0; t <= 300; t += 5) pts.push([t, ...at(0, 0)]); // search 5 min
    for (let t = 305; t <= 1800; t += 5) pts.push([t, ...at(500, 0)]); // far away
    for (let t = 1805; t <= 1820; t += 5) pts.push([t, ...at(0, 0)]); // walk past at the end
    const [v] = detectVisits(pts, [cache(4, 0)]);
    expect(v).toMatchObject({ arriveS: 0, leaveS: 300 });
  });
});

describe("stops and moving speed", () => {
  it("finds a coffee stop and leaves it out of the moving speed", () => {
    const pts = thinTrack(
      walkEast(3000, 1.4, [{ atM: 1500, seconds: 900, jitterM: 1 }]),
    );
    const stops = detectStops(pts);
    expect(stops).toHaveLength(1);
    expect(stops[0]!.endS - stops[0]!.startS).toBeGreaterThanOrEqual(890);
    const { mps } = movingSpeed(pts, stops);
    expect(mps! * 3.6).toBeCloseTo(1.4 * 3.6, 1);
  });

  it("has no speed for a walk under 300 m", () => {
    expect(movingSpeed(walkEast(200, 1.4), []).mps).toBeNull();
  });
});

describe("computeTrackStats", () => {
  it("adds it up and fits the stored schema", () => {
    const pts = thinTrack(
      walkEast(2500, 1.25, [
        { atM: 800, seconds: 600, jitterM: 3 },
        { atM: 1600, seconds: 300, jitterM: 3 },
      ]),
    );
    const stats = computeTrackStats(pts, [
      { id: 1, ...toLL(800, 5) },
      { id: 2, ...toLL(2000, 300) },
    ]);
    expect(stats.visits.map((v) => v.cacheId)).toEqual([1]);
    expect(stats.meters).toBeGreaterThan(2400);
    expect(stats.movingKmh).toBeCloseTo(4.5, 0);
    // The 300 s stop away from a cache is a stop; the 600 s at cache 1 is not.
    expect(stats.stopSeconds).toBeGreaterThan(250);
    expect(stats.stopSeconds).toBeLessThan(360);
    const stored = StoredActivityStats.parse({
      statsVersion: STATS_VERSION,
      ...stats,
    });
    expect(stored.visits[0]).toMatchObject({
      foundBefore: false,
      userOutcome: null,
    });
    expect(stored.visits).toHaveLength(1);
  });
});

describe("resolveVisitOutcome", () => {
  const H = 3_600_000;
  const walk = { startedAtMs: 10 * H, endedAtMs: 12 * H };
  const v = {
    cacheId: 1,
    arriveS: 600,
    leaveS: 900,
    passed: false,
    foundBefore: false,
    userOutcome: null,
  };
  const r = (
    visit: Partial<typeof v> & {
      userOutcome?: "found" | "dnf" | "skipped" | null;
    },
    foundAtMs: number | null,
    dataAtMs: number | null,
  ) => resolveVisitOutcome({ ...v, ...visit }, { foundAtMs, dataAtMs }, walk);

  it("waits for a sync after the walk", () => {
    expect(r({}, null, 9 * H)).toEqual({
      outcome: "pending",
      outcomeBy: "auto",
    });
    expect(r({}, null, null).outcome).toBe("pending");
  });

  it("a find since the walk began is found — marked on the walk or synced later", () => {
    expect(r({}, 11 * H, 9 * H).outcome).toBe("found");
    expect(r({}, 30 * H, 30 * H).outcome).toBe("found");
  });

  it("synced after the walk still unfound: a search stop is a didn't-find", () => {
    // 5 minutes at the cache (seen on UAT: 21 minutes), still not
    // found: looked for and not found, not skipped (owner, 2026-12-14).
    expect(r({}, null, 30 * H).outcome).toBe("dnf");
    expect(r({ leaveS: 600 + SEARCH_STOP_S }, null, 30 * H).outcome).toBe(
      "dnf",
    );
  });

  it("synced after the walk with a short stop, or found before, is skipped", () => {
    expect(r({ leaveS: 600 + SEARCH_STOP_S - 1 }, null, 30 * H).outcome).toBe(
      "skipped",
    );
    // Already found before the walk: unchanged, even if the find was re-imported.
    expect(r({ foundBefore: true }, 30 * H, 30 * H).outcome).toBe("skipped");
  });

  it("a walk-by is skipped; set by hand always wins", () => {
    expect(r({ passed: true }, 30 * H, 30 * H).outcome).toBe("skipped");
    expect(r({ userOutcome: "dnf" }, 30 * H, 30 * H)).toEqual({
      outcome: "dnf",
      outcomeBy: "user",
    });
  });
});

describe("compareLegs", () => {
  it("measures the walked leg between two visited caches", () => {
    const pts = thinTrack(
      walkEast(1200, 1.25, [
        { atM: 200, seconds: 300 },
        { atM: 1000, seconds: 300 },
      ]),
    );
    const visits = detectVisits(pts, [
      { id: 1, ...toLL(200, 0) },
      { id: 2, ...toLL(1000, 0) },
    ]);
    const legs = compareLegs(pts, visits, [
      { fromCacheId: 0, toCacheId: 1, meters: 210 },
      { fromCacheId: 1, toCacheId: 2, meters: 850 },
      { fromCacheId: 2, toCacheId: 3, meters: 100 },
    ]);
    expect(legs).toHaveLength(1);
    expect(legs[0]!.plannedMeters).toBe(850);
    // Leaving the 40 m circle of 1 to entering that of 2: ~720 m.
    expect(legs[0]!.walkedMeters).toBeGreaterThan(700);
    expect(legs[0]!.walkedMeters).toBeLessThan(740);
  });
});

function toLL(e: number, n: number) {
  const [lng, lat] = at(e, n);
  return { lng, lat };
}

describe("trackFromFixes (fixes from Garmin Connect, ADR-0052)", () => {
  it("sorts, drops impossible fixes, thins and starts at the first kept fix", () => {
    const t0 = Date.UTC(2030, 0, 1, 10);
    const fixes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((s) => ({
      t: t0 + s * 1000,
      ...toLL(s * 1.25, 0),
    }));
    const shuffled = [...fixes].reverse();
    shuffled.push({ t: t0 + 3_500, lng: 200, lat: 52 }); // out of range
    shuffled.push({ t: Number.NaN, lng: 5, lat: 52 });
    const track = trackFromFixes("Hike", shuffled);
    expect(track.name).toBe("Hike");
    expect(track.startedAt).toBe(new Date(t0).toISOString());
    expect(track.points[0]![0]).toBe(0);
    // thinned to one point per 5 s (or 10 m), the last fix kept
    expect(track.points.map((p) => p[0])).toEqual([0, 5, 10, 12]);
    expect(fixes).toHaveLength(13); // input untouched
  });

  it("refuses fewer than two usable fixes", () => {
    expect(() => trackFromFixes(null, [{ t: 0, lng: 5, lat: 52 }])).toThrow(
      TrackParseError,
    );
  });
});

describe("countsForTour", () => {
  it("counts the tour's planned caches and extra finds, not other caches near the track", () => {
    const planned = new Set([1, 2]);
    expect(countsForTour({ cacheId: 1, outcome: "skipped" }, planned)).toBe(
      true,
    );
    expect(countsForTour({ cacheId: 2, outcome: "pending" }, planned)).toBe(
      true,
    );
    expect(countsForTour({ cacheId: 3, outcome: "found" }, planned)).toBe(true);
    for (const outcome of ["dnf", "skipped", "pending"] as const)
      expect(countsForTour({ cacheId: 3, outcome }, planned)).toBe(false);
  });
});

describe("outingStats", () => {
  it("counts each cache once, with the best outcome of any recording", () => {
    expect(
      outingStats([
        { cacheId: 1, outcome: "skipped" },
        { cacheId: 1, outcome: "found" },
        { cacheId: 2, outcome: "dnf" },
        { cacheId: 2, outcome: "pending" },
        { cacheId: 3, outcome: "skipped" },
        { cacheId: 4, outcome: "pending" },
        { cacheId: 4, outcome: "skipped" },
      ]),
    ).toEqual({ caches: 4, found: 1, dnf: 1, skipped: 1, pending: 1 });
    expect(outingStats([])).toEqual({
      caches: 0,
      found: 0,
      dnf: 0,
      skipped: 0,
      pending: 0,
    });
  });
});
