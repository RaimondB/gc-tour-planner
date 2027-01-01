// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { Devices, Tours } from "@gctp/shared";
import { CachesRepository } from "../caches/caches.repository.js";
import {
  SavedToursRepository,
  type TourSummaryRow,
} from "../saved-tours/saved-tours.repository.js";
import { cacheGpx, type DeviceGpxCache } from "./cache-gpx.js";
import {
  buildCourse,
  cutWherePathEnds,
  haversine,
  type CourseRequest,
  type CourseStop,
  type LngLat,
} from "./course-geometry.js";
import {
  COURSE_SERVICE,
  CourseServiceError,
  type CourseService,
} from "./course-service.client.js";
import { deviceTourList } from "./device-tour-list.js";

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
 * The tour's native course name (≤ DEVICE_NAME_MAX): `<place> <km>`. From the
 * tour alone, so it never changes because of another tour; two tours of the
 * same place and distance may share it (a device app must not tell its
 * stored courses apart by name).
 */
export function deviceName(name: string, meters: number): string {
  return `${middleCut(placePart(name), PLACE_MAX)} ${kmLabel(meters)}`.trim();
}

/**
 * The name a device app lists (≤ DEVICE_LABEL_MAX): the whole place part,
 * without the distance (the row carries that separately). From the tour alone,
 * like deviceName().
 */
export function deviceLabel(name: string): string {
  return middleCut(placePart(name) || name.trim(), Devices.DEVICE_LABEL_MAX);
}

/** A position as a device gets it: `[lat, lon]`, 5 decimals (~1 m). */
function latLon([lon, lat]: LngLat): [number, number] {
  const r = (v: number) => Math.round(v * 1e5) / 1e5;
  return [r(lat), r(lon)];
}

/** `[lat, lon]` of the tour's start anchor. */
function startOf(geojson: string): [number, number] {
  return latLon(
    (JSON.parse(geojson) as { coordinates: [number, number] }).coordinates,
  );
}

/**
 * The tour's version for a device: changes whenever the tour does, to the
 * second (two changes within one second share it).
 */
function revOf(row: { updated_at: Date }): number {
  return Math.floor(new Date(row.updated_at).getTime() / 1000);
}

/**
 * The `walks` a device gets: 0 only for a tour still to do. A tour done
 * without a walk (all its caches found, ADR-0057) goes out as one walk,
 * because device apps read anything above 0 as walked.
 */
function walksOf(row: TourSummaryRow): number {
  const done = Tours.tourDone({
    walkCount: row.walk_count,
    foundCount: row.found_count,
    stillToFind: row.still_to_find,
  });
  return done ? Math.max(row.walk_count, 1) : 0;
}

interface TourStop {
  id: number;
  /** Its number on the web map: the place in the tour, from 1. */
  number: number;
  code: string;
  at: LngLat;
}

/**
 * The tour's caches in tour order, at the location saved with the tour. A
 * cache missing from the saved tour is null, so that the others keep the
 * number they have on the web map.
 */
function stopsOf(plan: Tours.StoredPlan): (TourStop | null)[] {
  const byId = new Map(plan.caches.map((c) => [c.id, c]));
  return plan.orderedCacheIds.map((id, i) => {
    const c = byId.get(id);
    return c
      ? { id, number: i + 1, code: c.code, at: c.location.coordinates }
      : null;
  });
}

/**
 * The course points a device can ask for (FR-D2.2):
 * - `none`: the path alone, for a device that already holds the caches as
 *   geocaches (ADR-0059);
 * - `at-cache`: each at its cache, named with the GC code;
 * - `on-path`: each where you leave the path for the cache, with its number
 *   in the name and an icon of its own, for a device that marks the caches
 *   themselves (FR-D2.7).
 */
export type CoursePointForm = "none" | "at-cache" | "on-path";

/** FIT course point type of the `on-path` form: a crosshair on a watch. */
const ON_PATH_TYPE = "navaid";

/** What to ask of the course service for this tour. */
function courseOf(
  name: string,
  plan: Tours.StoredPlan,
  form: CoursePointForm,
): CourseRequest {
  const onPath = form === "on-path";
  const sections: LngLat[][] = [];
  const legInto = new Map<number, { section: number; hasPath: boolean }>();
  for (const leg of plan.legs) {
    const line = leg.geometry.coordinates;
    const { path, last } = onPath
      ? cutWherePathEnds(line, leg.offPath)
      : { path: line, last: null };
    legInto.set(leg.toCacheId, {
      section: sections.length,
      hasPath: path !== null,
    });
    if (path) sections.push(path);
    if (last) sections.push(last);
  }
  if (sections.length === 0) sections.push(plan.polyline.coordinates);

  const stops = stopsOf(plan).flatMap((s): CourseStop[] => {
    if (!s || form === "none") return [];
    const leg = legInto.get(s.id);
    const stop = { name: s.code, at: s.at, section: leg?.section };
    if (!onPath) return [stop];
    return [
      {
        ...stop,
        name: `#${s.number} ${s.code}`,
        onPath: leg?.hasPath ?? true,
        type: ON_PATH_TYPE,
      },
    ];
  });
  return buildCourse(name, sections, stops, COURSE_MAX_POINTS);
}

export type DeviceTourListMode = "all" | "open" | "both";

export interface DeviceTourListOptions {
  /** At most this many per part (default DEVICE_TOUR_DEFAULT, FR-D2.5). */
  max?: number;
  /** The device's rough `[lat, lon]`: closest start first instead of newest. */
  near?: [number, number] | null;
}

/** The device API's view of the user's saved tours (FR-D2). Owner-scoped. */
@Injectable()
export class DeviceToursService {
  private readonly log = new Logger(DeviceToursService.name);

  constructor(
    private readonly tours: SavedToursRepository,
    @Inject(COURSE_SERVICE) private readonly courses: CourseService,
    private readonly caches: CachesRepository,
  ) {}

  /**
   * Newest first, at most `max` tours per part (FR-D2, FR-D4), within the
   * limits of the whole answer (deviceTourList()):
   * `open` the tours still to do, `both` those and then the done ones,
   * `all` the newest of every tour (clients before FR-D4). With `near`, the
   * tours that start closest to it instead (FR-D2.5; ties stay newest
   * first); `near` is used for this sort only.
   */
  async list(
    userId: string,
    mode: DeviceTourListMode = "all",
    { max, near }: DeviceTourListOptions = {},
  ): Promise<Devices.DeviceTourList> {
    const newest = await this.tours.list(userId); // newest first
    const rows = near
      ? newest
          .map((r, i) => {
            const [lat, lon] = startOf(r.start_geojson);
            return { r, i, d: haversine([near[1], near[0]], [lon, lat]) };
          })
          .sort((a, b) => a.d - b.d || a.i - b.i)
          .map((x) => x.r)
      : newest;
    const limit = max ?? Devices.DEVICE_TOUR_DEFAULT;
    const open = rows.filter((r) => walksOf(r) === 0);
    let picked = rows.slice(0, limit);
    if (mode !== "all") {
      const done =
        mode === "both"
          ? rows.filter((r) => walksOf(r) > 0).slice(0, limit)
          : [];
      picked = [...open.slice(0, limit), ...done];
    }
    return deviceTourList(
      picked.map((r) => [
        r.id,
        deviceName(r.name, Number(r.total_meters)),
        Math.round(Number(r.total_meters)),
        r.cache_count,
        revOf(r),
        walksOf(r),
        ...startOf(r.start_geojson),
        deviceLabel(r.name),
      ]),
      open.length,
    );
  }

  /**
   * The tour as a native FIT course: path + one course point per cache, in the
   * form the device asked for (FR-D2.2).
   */
  async courseFit(
    userId: string,
    tourId: string,
    form: CoursePointForm = "at-cache",
  ): Promise<Buffer> {
    if (!this.courses.enabled)
      throw new NotFoundException("FIT courses are not available here");
    const row = await this.tours.findById(userId, tourId);
    if (!row) throw new NotFoundException("Tour not found");
    const req = courseOf(
      deviceName(row.name, Number(row.total_meters)),
      Tours.StoredPlan.parse(row.plan),
      form,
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

  /**
   * Where the tour's caches are, in tour order (FR-D2.7): the same places as
   * the course points of the default course. Owner-scoped.
   */
  async cachePlaces(
    userId: string,
    tourId: string,
  ): Promise<Devices.DeviceCachePlaces> {
    const row = await this.tours.findById(userId, tourId);
    if (!row) throw new NotFoundException("Tour not found");
    return {
      v: 1,
      r: revOf(row),
      c: stopsOf(Tours.StoredPlan.parse(row.plan)).flatMap((s) =>
        s ? latLon(s.at) : [null, null],
      ),
    };
  }

  /**
   * One part of the tour's caches as a geocache GPX (FR-D2.6): at most
   * DEVICE_CACHE_PART caches, in tour order, at the location the course uses
   * (the one saved with the tour). Type, size, D/T, found state and hint
   * (unless `hints` is false) come from the user's cache data; a cache since
   * removed from it keeps its saved code, type, name and location, without
   * D/T. Owner-scoped; 404 for someone else's tour or a part past the end.
   */
  async cachesGpx(
    userId: string,
    tourId: string,
    part: number,
    hints = true,
  ): Promise<string> {
    const row = await this.tours.findById(userId, tourId);
    if (!row) throw new NotFoundException("Tour not found");
    const plan = Tours.StoredPlan.parse(row.plan);
    const per = Devices.DEVICE_CACHE_PART;
    const ids = plan.orderedCacheIds.slice(part * per, (part + 1) * per);
    if (ids.length === 0) throw new NotFoundException("No such part");

    const saved = new Map(plan.caches.map((c) => [c.id, c]));
    const [found, hintOf] = await Promise.all([
      this.caches.findByIds(userId, ids),
      hints
        ? this.caches.findHints(userId, ids)
        : Promise.resolve(new Map<number, string>()),
    ]);
    const current = new Map(found.map((c) => [c.id, c]));
    const caches = ids.flatMap((id): DeviceGpxCache[] => {
      const s = saved.get(id);
      const c = current.get(id);
      const at = (s ?? c)?.location.coordinates;
      if (!at) return [];
      return [
        {
          id,
          code: c?.code ?? s!.code,
          name: c?.name ?? s!.name,
          type: c?.type ?? s!.type,
          lat: at[1],
          lon: at[0],
          difficulty: c?.difficulty ?? null,
          terrain: c?.terrain ?? null,
          size: c?.size ?? null,
          found: c?.foundByMe ?? false,
          archived: c?.archived ?? false,
          disabled: c?.disabled ?? false,
          hint: hintOf.get(id) ?? null,
        },
      ];
    });
    const parts = Math.ceil(plan.orderedCacheIds.length / per);
    const title = deviceLabel(row.name);
    return cacheGpx(
      parts > 1 ? `${title} ${part + 1}/${parts}` : title,
      caches,
    );
  }
}
