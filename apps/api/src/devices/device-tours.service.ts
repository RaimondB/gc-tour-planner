// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { Devices, Tours } from "@gctp/shared";
import { SavedToursRepository } from "../tours/saved-tours.repository.js";
import { buildCourse } from "./course-geometry.js";
import {
  COURSE_SERVICE,
  CourseServiceError,
  type CourseService,
} from "./course-service.client.js";

/**
 * Course files cross the phone relay, which refused 24 KB responses on both
 * target devices in stage 0. A FIT record is ~17 bytes: 600 points ≈ 10 KB.
 */
export const COURSE_MAX_POINTS = 600;

const PLACE_MAX = 11;

/** "6.2k" under 10 km, "12k" from 10 km. */
function kmLabel(meters: number): string {
  const km = meters / 1000;
  return km < 9.95 ? `${km.toFixed(1)}k` : `${Math.round(km)}k`;
}

/**
 * The part of a tour name that tells tours apart: stats (distance, cache
 * counts) and separators removed — they come back as one compact distance.
 * `Wageningen — 8.3 km · 12 caches` → `Wageningen`; `ede-14c-6km` → `ede`.
 */
export function placePart(name: string): string {
  return name
    .replace(/\d+(?:[.,]\d+)?\s*km\b/gi, " ")
    .replace(/\b\d+\s*(?:caches|cache|cal|c)\b/gi, " ")
    .replace(/[—–·•|_,/]+|\s-\s|-/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Cut the middle so both ends survive: `Bospark noordoost` → `Bospa…doost`. */
function middleCut(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = Math.ceil((max - 1) / 2);
  const tail = max - 1 - head;
  return `${s.slice(0, head).trimEnd()}…${s.slice(s.length - tail).trimStart()}`;
}

/**
 * Short, distinct device names (≤ DEVICE_NAME_MAX) for a user's tours, keyed by
 * id: `<place> <km>`, and `·2`, `·3`… on newer tours that would otherwise
 * collide. Input oldest first so an existing tour keeps its name.
 */
export function deviceNames(
  tours: readonly { id: string; name: string; meters: number }[],
): Map<string, string> {
  const out = new Map<string, string>();
  const seen = new Map<string, number>();
  for (const t of tours) {
    const base =
      `${middleCut(placePart(t.name), PLACE_MAX)} ${kmLabel(t.meters)}`.trim();
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    out.set(t.id, n === 1 ? base : `${base}·${n}`);
  }
  return out;
}

/**
 * The names a watch lists (≤ DEVICE_LABEL_MAX), keyed by id: the whole place
 * part, without the distance (the watch shows that on its own line), and
 * `·2`, `·3`… on newer tours with the same place and distance. Input oldest
 * first, like deviceNames().
 */
export function deviceLabels(
  tours: readonly { id: string; name: string; meters: number }[],
): Map<string, string> {
  const out = new Map<string, string>();
  const seen = new Map<string, number>();
  for (const t of tours) {
    const place = middleCut(
      placePart(t.name) || t.name.trim(),
      Devices.DEVICE_LABEL_MAX - 3,
    );
    const key = `${place} ${kmLabel(t.meters)}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    out.set(t.id, n === 1 ? place : `${place}·${n}`);
  }
  return out;
}

/** `[lat, lon]` of the tour's start anchor, 5 decimals (~1 m). */
function startOf(geojson: string): [number, number] {
  const [lon, lat] = (JSON.parse(geojson) as { coordinates: [number, number] })
    .coordinates;
  const r = (v: number) => Math.round(v * 1e5) / 1e5;
  return [r(lat), r(lon)];
}

function oldestFirst(
  rows: readonly { id: string; name: string; total_meters: unknown }[],
): { id: string; name: string; meters: number }[] {
  return [...rows].reverse().map((r) => ({
    id: r.id,
    name: r.name,
    meters: Number(r.total_meters),
  }));
}

export type DeviceTourListMode = "all" | "open" | "both";

/** The device API's view of the user's saved tours (FR-D2). Owner-scoped. */
@Injectable()
export class DeviceToursService {
  private readonly log = new Logger(DeviceToursService.name);

  constructor(
    private readonly tours: SavedToursRepository,
    @Inject(COURSE_SERVICE) private readonly courses: CourseService,
  ) {}

  /**
   * Newest first, at most DEVICE_TOUR_LIMIT tours per part (FR-D2, FR-D4):
   * `open` the tours not walked yet, `both` those and then the walked ones,
   * `all` the newest of every tour (clients before FR-D4).
   */
  async list(
    userId: string,
    mode: DeviceTourListMode = "all",
  ): Promise<Devices.DeviceTourList> {
    const rows = await this.tours.list(userId); // newest first
    const names = await this.names(userId, rows);
    const labels = deviceLabels(oldestFirst(rows));
    const limit = Devices.DEVICE_TOUR_LIMIT;
    let picked = rows.slice(0, limit);
    if (mode !== "all") {
      const open = rows.filter((r) => r.walk_count === 0).slice(0, limit);
      const walked =
        mode === "both"
          ? rows.filter((r) => r.walk_count > 0).slice(0, limit)
          : [];
      picked = [...open, ...walked];
    }
    return {
      v: 1,
      t: picked.map((r) => [
        r.id,
        names.get(r.id)!,
        Math.round(Number(r.total_meters)),
        r.cache_count,
        Math.floor(new Date(r.updated_at).getTime() / 1000),
        r.walk_count,
        ...startOf(r.start_geojson),
        labels.get(r.id)!,
      ]),
    };
  }

  /** Device names over ALL the user's tours, so a name never changes with the list cut. */
  private async names(
    userId: string,
    rows?: Awaited<ReturnType<SavedToursRepository["list"]>>,
  ): Promise<Map<string, string>> {
    const all = rows ?? (await this.tours.list(userId));
    return deviceNames(oldestFirst(all));
  }

  /** The tour as a native FIT course: path + one course point per cache (GC code). */
  async courseFit(userId: string, tourId: string): Promise<Buffer> {
    if (!this.courses.enabled)
      throw new NotFoundException("FIT courses are not available here");
    const row = await this.tours.findById(userId, tourId);
    if (!row) throw new NotFoundException("Tour not found");
    const plan = Tours.StoredPlan.parse(row.plan);

    const byId = new Map(plan.caches.map((c) => [c.id, c]));
    const legInto = new Map(plan.legs.map((l) => [l.toCacheId, l.meters]));
    const stops = plan.orderedCacheIds.flatMap((id) => {
      const c = byId.get(id);
      if (!c) return [];
      return [
        {
          code: c.code,
          at: c.location.coordinates,
          legMeters: legInto.get(id),
        },
      ];
    });
    const legsTotal = plan.legs.reduce((sum, l) => sum + l.meters, 0);
    const name = (await this.names(userId)).get(tourId) ?? placePart(row.name);
    const req = buildCourse(
      name,
      plan.polyline.coordinates,
      stops,
      COURSE_MAX_POINTS,
      legsTotal,
    );
    try {
      return await this.courses.fit(req);
    } catch (err) {
      if (err instanceof CourseServiceError) {
        this.log.warn(
          `course service failed for tour ${tourId}: ${err.message}`,
        );
        throw new NotFoundException("Course could not be built");
      }
      throw err;
    }
  }
}
