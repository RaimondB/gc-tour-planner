// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { XMLParser } from "fast-xml-parser";
import { haversineMeters } from "../geo/projection.js";

/** One track point: seconds since the walk's start, longitude, latitude. */
export type TrackPoint = [tOffsetS: number, lng: number, lat: number];

export interface ParsedTrack {
  /** `<trk><name>` (or the file's `<metadata><name>`), when present. */
  name: string | null;
  /** ISO time of the first kept point. */
  startedAt: string;
  points: TrackPoint[];
  /** From the file's `<trk><type>` (Garmin, Strava write it); else walking. */
  sport: "walking" | "cycling";
}

/** The file has no usable recorded track (FR-A1): the message is user-facing. */
export class TrackParseError extends Error {}

/** Thinning and cleaning thresholds (ADR-0044). */
export const TRACK_RULES = {
  /** Keep a point once this many seconds passed since the last kept one … */
  thinSeconds: 5,
  /** … or once it is this far from it. */
  thinMeters: 10,
  /** Faster than this between two fixes is a GPS jump, not walking. */
  jumpMps: 8,
} as const;

interface GpxTrkpt {
  "@_lat"?: unknown;
  "@_lon"?: unknown;
  time?: unknown;
}

/**
 * Parse a recorded walk from a GPX file (FR-A1): every `<trk>/<trkseg>/<trkpt>`
 * with a time, in time order; routes (`<rte>`) and waypoints are ignored —
 * they are plans, not walks. Cleans GPS jumps and thins the track (see
 * {@link cleanTrack}, {@link thinTrack}). Throws {@link TrackParseError} when
 * fewer than two timed points remain.
 */
export function parseGpxTrack(xml: string): ParsedTrack {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    removeNSPrefix: true,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    isArray: (name) => name === "trk" || name === "trkseg" || name === "trkpt",
  });
  let doc: {
    gpx?: {
      metadata?: { name?: unknown };
      trk?: {
        name?: unknown;
        type?: unknown;
        trkseg?: { trkpt?: GpxTrkpt[] }[];
      }[];
    };
  };
  try {
    doc = parser.parse(xml) as typeof doc;
  } catch {
    throw new TrackParseError("This file isn't valid GPX.");
  }
  if (!doc.gpx) throw new TrackParseError("This file isn't GPX.");

  const timed: { t: number; lng: number; lat: number }[] = [];
  for (const trk of doc.gpx.trk ?? []) {
    for (const seg of trk.trkseg ?? []) {
      for (const p of seg.trkpt ?? []) {
        const lat = Number(p["@_lat"]);
        const lng = Number(p["@_lon"]);
        const t = typeof p.time === "string" ? Date.parse(p.time) : NaN;
        if (
          !Number.isFinite(lat) ||
          !Number.isFinite(lng) ||
          !Number.isFinite(t) ||
          Math.abs(lat) > 90 ||
          Math.abs(lng) > 180
        )
          continue;
        timed.push({ t, lng, lat });
      }
    }
  }
  if (timed.length < 2) {
    throw new TrackParseError(
      (doc.gpx.trk?.length ?? 0) === 0
        ? "This GPX has no recorded track — export the walk itself (an activity), not a course or route."
        : "This track has no timestamps — export the recorded activity, not a course.",
    );
  }
  const name =
    textOf(doc.gpx.trk?.[0]?.name) ?? textOf(doc.gpx.metadata?.name) ?? null;
  const type = textOf(doc.gpx.trk?.[0]?.type) ?? "";
  return trackFromFixes(
    name,
    timed,
    /cycl|bik|ride/i.test(type) ? "cycling" : "walking",
  );
}

/** A position with its time (epoch ms), as recorded. */
export interface TimedFix {
  t: number;
  lng: number;
  lat: number;
}

/**
 * Turn recorded fixes from any source (a GPX file, Garmin Connect's activity
 * details) into a walk: time order, GPS jumps cleaned, thinned, rebased on
 * the first kept point. Throws {@link TrackParseError} when fewer than two
 * points remain.
 */
export function trackFromFixes(
  name: string | null,
  fixes: readonly TimedFix[],
  sport: ParsedTrack["sport"] = "walking",
): ParsedTrack {
  const timed = fixes.filter(
    (p) =>
      Number.isFinite(p.t) &&
      Number.isFinite(p.lat) &&
      Number.isFinite(p.lng) &&
      Math.abs(p.lat) <= 90 &&
      Math.abs(p.lng) <= 180,
  );
  if (timed.length < 2) throw new TrackParseError("This track is too short.");
  timed.sort((a, b) => a.t - b.t);
  const t0 = timed[0]!.t;
  const raw: TrackPoint[] = timed.map((p) => [(p.t - t0) / 1000, p.lng, p.lat]);
  const points = thinTrack(cleanTrack(raw));
  if (points.length < 2) throw new TrackParseError("This track is too short.");
  // Rebase on the first kept point (cleaning may drop the first fixes).
  const shift = points[0]![0];
  return {
    name: name === null ? null : textOf(name),
    startedAt: new Date(t0 + shift * 1000).toISOString(),
    points: shift === 0 ? points : points.map(([t, x, y]) => [t - shift, x, y]),
    sport,
  };
}

function textOf(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim();
  return s.length > 0 ? s.slice(0, 200) : null;
}

const mps = (a: TrackPoint, b: TrackPoint): number => {
  const dt = b[0] - a[0];
  const d = haversineMeters([a[1], a[2]], [b[1], b[2]]);
  return dt <= 0 ? (d > 1 ? Infinity : 0) : d / dt;
};

/**
 * Drop GPS jumps (ADR-0044): a point reached faster than
 * {@link TRACK_RULES.jumpMps} from its neighbours on both sides is a spike.
 * At the ends, where there is only one neighbour, a too-fast first (or last)
 * hop drops the end point — the drift of a receiver still finding its fix,
 * which would otherwise make every following point look like a jump.
 * Duplicate timestamps keep the first point. Pure.
 */
export function cleanTrack(points: readonly TrackPoint[]): TrackPoint[] {
  let pts = points.filter((p, i) => i === 0 || p[0] > points[i - 1]![0]);
  for (let pass = 0; pass < 5; pass += 1) {
    const max = TRACK_RULES.jumpMps;
    const keep = pts.filter((p, i) => {
      const prev = pts[i - 1];
      const next = pts[i + 1];
      if (!prev && next) {
        const after = pts[i + 2];
        // Drop the first fix when it jumps but the next hop doesn't.
        return !(mps(p, next) > max && (!after || mps(next, after) <= max));
      }
      if (prev && !next) {
        const before = pts[i - 2];
        return !(mps(prev, p) > max && (!before || mps(before, prev) <= max));
      }
      if (prev && next) return !(mps(prev, p) > max && mps(p, next) > max);
      return true;
    });
    if (keep.length === pts.length) break;
    pts = keep;
  }
  return pts;
}

/**
 * Thin a track (ADR-0044): keep a point when at least
 * {@link TRACK_RULES.thinSeconds} passed or it moved
 * {@link TRACK_RULES.thinMeters} since the last kept point; always keep the
 * first and last. A 1 Hz walk shrinks ~5× while standing still keeps a point
 * every few seconds, so visit times stay exact. Pure.
 */
export function thinTrack(points: readonly TrackPoint[]): TrackPoint[] {
  if (points.length <= 2) return [...points];
  const out: TrackPoint[] = [points[0]!];
  for (let i = 1; i < points.length - 1; i += 1) {
    const p = points[i]!;
    const last = out[out.length - 1]!;
    if (
      p[0] - last[0] >= TRACK_RULES.thinSeconds ||
      haversineMeters([last[1], last[2]], [p[1], p[2]]) >=
        TRACK_RULES.thinMeters
    )
      out.push(p);
  }
  out.push(points[points.length - 1]!);
  return out;
}

/** Walked metres along a track. Pure. */
export function trackMeters(points: readonly TrackPoint[]): number {
  let m = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]!;
    const b = points[i]!;
    m += haversineMeters([a[1], a[2]], [b[1], b[2]]);
  }
  return m;
}
