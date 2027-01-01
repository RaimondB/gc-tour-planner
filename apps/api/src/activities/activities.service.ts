// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
} from "@nestjs/common";
import { Activities, type Tours } from "@gctp/shared";
import { GpxReader } from "../file-reading/gpx-reader.service.js";
import { PlacesRepository } from "../osm/places.repository.js";
import {
  ConsentPurgeRegistry,
  PrivacyService,
} from "../privacy/privacy.service.js";
import { SavedToursRepository } from "../saved-tours/saved-tours.repository.js";
import {
  type ActivityRow,
  ActivitiesRepository,
  type NearCacheRow,
} from "./activities.repository.js";

/** A track point within this distance of a tour's route counts as on it. */
const MATCH_RADIUS_M = 50;
/** Points sampled from the track to rank tours. */
const MATCH_SAMPLE = 200;
const MATCH_LIMIT = 5;
/** Longest accepted walk after thinning (~10 h at a point per 5 s is 7 200). */
const MAX_POINTS = 20_000;
/** A synced walk joins a tour without asking when this share follows it. */
export const AUTO_MATCH_OVERLAP = 0.5;

/** What {@link ActivitiesService.importSynced} did with a synced walk. */
export interface SyncedImport {
  result: "imported" | "ignored" | "no_consent";
  /** External ids of stored walks it replaced (the same outing, recorded worse). */
  replaced: string[];
}

/** One recording of an outing, as far as choosing between recordings goes. */
export interface Recording {
  name: string | null;
  heartRate: boolean;
  seconds: number;
}

/** "GC …": the owner names the walks they mean after the geocaching tour. */
const GC_NAME = /^gc/i;

/**
 * Is `a` the better of two recordings of one outing (owner decision,
 * 2026-12-14)? A walk named "GC…" first; then one with heart rate — recorded
 * on a worn device, a watch rather than a handheld; then the longer one.
 */
export function betterRecording(a: Recording, b: Recording): boolean {
  const rank = (r: Recording): [number, number, number] => [
    GC_NAME.test(r.name ?? "") ? 1 : 0,
    r.heartRate ? 1 : 0,
    r.seconds,
  ];
  const [x, y] = [rank(a), rank(b)];
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}
const UNIQUE_VIOLATION = "23505";

interface ParsedWalk {
  track: Activities.ParsedTrack;
  line: { type: "LineString"; coordinates: [number, number][] };
  near: NearCacheRow[];
  stats: Activities.TrackStats;
}

/**
 * Imported walks (FR-A1–FR-A5, ADR-0044): parse a recorded track, find the
 * caches it visited and the saved tour it walked, store it with the user's
 * consent. Track positions are never logged.
 */
@Injectable()
export class ActivitiesService implements OnModuleInit {
  private readonly logger = new Logger(ActivitiesService.name);

  constructor(
    private readonly repo: ActivitiesRepository,
    private readonly tours: SavedToursRepository,
    private readonly places: PlacesRepository,
    private readonly privacy: PrivacyService,
    private readonly purges: ConsentPurgeRegistry,
    private readonly reader: GpxReader,
  ) {}

  onModuleInit(): void {
    this.purges.register("walks", (userId, trx) =>
      this.repo.purgeWalks(userId, trx),
    );
  }

  /** Parse and analyse a walk; stores nothing, so needs no consent. */
  async preview(
    ownerId: string,
    gpx: string | Uint8Array,
  ): Promise<Activities.ActivityPreview> {
    const walk = await this.analyse(ownerId, gpx);
    const matches = await this.matches(ownerId, walk);
    const byId = new Map(walk.near.map((c) => [Number(c.id), c]));
    const startedMs = Date.parse(walk.track.startedAt);
    const walkTimes = {
      startedAtMs: startedMs,
      endedAtMs: Date.parse(endOf(walk.track)),
    };
    return {
      name: walk.track.name,
      startedAt: walk.track.startedAt,
      endedAt: endOf(walk.track),
      points: walk.track.points,
      meters: walk.stats.meters,
      seconds: walk.stats.seconds,
      movingKmh: walk.stats.movingKmh,
      matches: matches.map((m) => ({
        tourId: m.id,
        name: m.name,
        overlap: Math.round(m.overlap * 1000) / 1000,
        createdAt: m.created_at.toISOString(),
        cacheIds: m.cache_ids.map(Number),
      })),
      visits: walk.stats.visits.map((v) => {
        const c = byId.get(v.cacheId)!;
        const stored = storedVisit(v, c, startedMs);
        return {
          cacheId: v.cacheId,
          arriveS: v.arriveS,
          leaveS: v.leaveS,
          passed: v.passed,
          code: c.code,
          name: c.name,
          type: c.type,
          location: { type: "Point", coordinates: [c.lng, c.lat] },
          foundByMe: c.found_at !== null,
          outcome: resolveVisitOutcome(stored, stateOf(c), walkTimes).outcome,
        };
      }),
    };
  }

  /**
   * Store a walk (FR-A2): with `tourId` it joins that tour, without it a new ad
   * hoc tour is made from the walk. Needs the walks consent (FR-A5).
   */
  async create(
    ownerId: string,
    gpx: string | Uint8Array,
    source: Activities.ActivitySource,
    fields: Activities.CreateActivityFields,
  ): Promise<Activities.CreatedActivity> {
    if (!(await this.privacy.hasConsent(ownerId, "walks"))) {
      throw new ForbiddenException({
        message: "Storing walks needs your consent",
        code: "walks_consent_required",
      });
    }
    const walk = await this.analyse(ownerId, gpx);
    if (fields.tourId && !(await this.tours.findById(ownerId, fields.tourId)))
      throw new NotFoundException("Tour not found");
    return this.store(ownerId, walk, {
      source,
      tourId: fields.tourId ?? null,
      outcomes: fields.outcomes,
    });
  }

  /**
   * Import a walk synced from elsewhere (Garmin Connect, ADR-0052) without
   * asking. Only a walk that visited a cache the user hadn't found before it
   * counts (so no stub recordings, walks that merely pass a tour, or everyday
   * walks that pause at old finds); a new ad hoc tour also takes a find or a
   * {@link Activities.SEARCH_STOP_S} stop at such a cache. A walk the user deleted
   * before is never imported again. Only one per
   * outing: when it overlaps stored walks in time it replaces them if it is
   * the better recording ({@link betterRecording}) and they came from the
   * same source, else it is ignored. A walk the user uploaded is never
   * replaced. It joins the ad hoc tour of a walk it replaces if it touches
   * that route, else the planned tour it follows (≥
   * {@link AUTO_MATCH_OVERLAP}), else the planned tour of a walk it replaces
   * if it touches that route, else an ad hoc tour of the same day whose route
   * it touches (a restarted recording), else becomes an ad hoc tour. An ad
   * hoc tour it joins is remade from all its walks. Walks
   * and rides alike; the sport is kept. One already stored under this
   * external id is ignored.
   */
  async importSynced(
    ownerId: string,
    input: {
      source: Activities.ActivitySource;
      externalId: string;
      name: string | null;
      heartRate: boolean;
      sport?: Activities.ActivitySport;
      fixes: readonly Activities.TimedFix[];
    },
  ): Promise<SyncedImport> {
    const ignored: SyncedImport = { result: "ignored", replaced: [] };
    if (!(await this.privacy.hasConsent(ownerId, "walks")))
      return { result: "no_consent", replaced: [] };
    if (await this.repo.isDismissed(ownerId, input.source, input.externalId))
      return ignored;
    let track: Activities.ParsedTrack;
    try {
      track = Activities.trackFromFixes(
        input.name,
        input.fixes,
        input.sport ?? "walking",
      );
    } catch (err) {
      if (err instanceof Activities.TrackParseError) return ignored;
      throw err;
    }
    if (track.points.length > MAX_POINTS) return ignored;
    const walk = await this.analyseTrack(ownerId, track);
    // A geocaching walk visits a cache the user hadn't found yet: no stubs,
    // no walks that pass a tour, no everyday walks past old finds.
    const startedMs = Date.parse(track.startedAt);
    const near = new Map(walk.near.map((c) => [Number(c.id), c]));
    const open = walk.stats.visits.filter((v) => {
      const foundAt = near.get(v.cacheId)?.found_at ?? null;
      return !v.passed && (foundAt === null || foundAt.getTime() >= startedMs);
    });
    if (open.length === 0) return ignored;
    // A tour of its own takes a real search: a find since the walk began, or
    // a stop of SEARCH_STOP_S at a cache still to find (owner, 2026-12-14).
    const searched = open.some(
      (v) =>
        v.leaveS - v.arriveS >= Activities.SEARCH_STOP_S ||
        near.get(v.cacheId)?.found_at != null,
    );

    const endedAt = endOf(track);
    const same = await this.repo.overlappingWalks(
      ownerId,
      track.startedAt,
      endedAt,
    );
    const candidate: Recording = {
      name: track.name,
      heartRate: input.heartRate,
      seconds: (Date.parse(endedAt) - Date.parse(track.startedAt)) / 1000,
    };
    if (
      same.some(
        (w) =>
          w.source !== input.source ||
          w.external_id === input.externalId ||
          !betterRecording(candidate, {
            name: w.name,
            heartRate: w.has_heart_rate,
            seconds: (w.ended_at.getTime() - w.started_at.getTime()) / 1000,
          }),
      )
    )
      return ignored;

    const tourId = await this.tourForSynced(ownerId, walk, [
      ...new Set(same.map((w) => w.tour_id)),
    ]);
    if (!tourId && !searched) return ignored;
    const rebuildAdhoc =
      tourId !== null && (await this.repo.isAdhoc(ownerId, tourId));
    try {
      await this.store(ownerId, walk, {
        source: input.source,
        tourId,
        outcomes: [],
        externalId: input.externalId,
        hasHeartRate: input.heartRate,
        replaces: same.map((w) => w.id),
        rebuildAdhoc,
      });
    } catch (err) {
      // Stored meanwhile (two syncs racing): the unique index refused it.
      if ((err as { code?: string }).code === UNIQUE_VIOLATION) return ignored;
      throw err;
    }
    return {
      result: "imported",
      replaced: same.flatMap((w) => (w.external_id ? [w.external_id] : [])),
    };
  }

  /**
   * The tour a synced walk joins, or null for none. `replacedTourIds` are the
   * tours of the recordings it replaces: those count only when the walk
   * touches their route, the most touched first — a recording can be in a
   * tour far from this one. A replaced ad hoc tour goes before a planned one:
   * it was made from the recording that goes, so it would stay behind empty.
   */
  private async tourForSynced(
    ownerId: string,
    walk: ParsedWalk,
    replacedTourIds: readonly string[],
  ): Promise<string | null> {
    const sample = sampleOf(walk);
    const replaced =
      replacedTourIds.length > 0
        ? await this.repo.matchTours(
            ownerId,
            sample,
            MATCH_RADIUS_M,
            replacedTourIds.length,
            { tourIds: replacedTourIds },
          )
        : [];
    const adhoc = replaced.find((t) => t.origin === "adhoc");
    if (adhoc) return adhoc.id;
    // A planned tour the walk mostly follows.
    const planned = (
      await this.repo.matchTours(ownerId, sample, MATCH_RADIUS_M, 1, {
        plannedOnly: true,
      })
    )[0];
    if (planned && planned.overlap >= AUTO_MATCH_OVERLAP) return planned.id;
    if (replaced[0]) return replaced[0].id;
    // An ad hoc tour of the same day it touches (the recording was stopped
    // and started again). Ad hoc tours are one outing: another day never
    // joins them.
    return this.repo.sameDayAdhocTour(
      ownerId,
      walk.track.startedAt,
      sample,
      MATCH_RADIUS_M,
    );
  }

  /**
   * Store an analysed walk (FR-A2): with `tourId` it joins that tour, without
   * it a new ad hoc tour is made from the walk.
   */
  private async store(
    ownerId: string,
    walk: ParsedWalk,
    opts: {
      source: Activities.ActivitySource;
      tourId: string | null;
      outcomes: Activities.CreateActivityFields["outcomes"];
      externalId?: string;
      hasHeartRate?: boolean;
      /** Walks of the same outing this one replaces, in the same transaction. */
      replaces?: readonly string[];
      /** `tourId` is ad hoc: remake it from its walks with this one. */
      rebuildAdhoc?: boolean;
    },
  ): Promise<Activities.CreatedActivity> {
    const chosen = new Map(opts.outcomes.map((o) => [o.cacheId, o.outcome]));
    const stats = storedStats(walk, chosen);
    const startedAt = new Date(walk.track.startedAt);
    const endedAt = new Date(endOf(walk.track));
    const sport = walk.track.sport;

    const adhoc = opts.tourId
      ? null
      : await this.adhocTour(ownerId, walk, stats, sport);
    const rebuilt =
      opts.tourId && opts.rebuildAdhoc
        ? await this.rebuiltAdhoc(
            ownerId,
            opts.tourId,
            walk,
            opts.replaces ?? [],
          )
        : null;
    const row = await this.repo.transaction(async (trx) => {
      await this.repo.deleteMany(ownerId, opts.replaces ?? [], trx);
      const tourId = opts.tourId ?? (await this.tours.save(adhoc!, trx)).id;
      if (rebuilt) await this.tours.update(ownerId, tourId, rebuilt, trx);
      return this.repo.insert(
        {
          ownerId,
          tourId,
          name: walk.track.name,
          source: opts.source,
          externalId: opts.externalId ?? null,
          hasHeartRate: opts.hasHeartRate ?? false,
          sport,
          startedAt,
          endedAt,
          points: walk.track.points,
          geom: walk.line,
          stats,
        },
        trx,
      );
    });
    // The response is the summary: the client already has the track.
    const { points: _points, ...activity } = (
      await this.resolve(ownerId, [row])
    )[0]!;
    return { activity, tourCreated: adhoc !== null };
  }

  /** The user's tours this walk follows, best first (FR-A1). */
  private async matches(ownerId: string, walk: ParsedWalk) {
    return this.repo.matchTours(
      ownerId,
      sampleOf(walk),
      MATCH_RADIUS_M,
      MATCH_LIMIT,
    );
  }

  /**
   * An ad hoc tour remade from its walks — the ones it keeps and this new
   * one — as one outing: their tracks joined in time order are the route,
   * named after the first "GC…" walk (else the first named one). A better
   * recording thus renames and reroutes the tour, and a continuation
   * recorded after a stop extends it (owner, 2026-12-14). Edited in place, so
   * the tour keeps its id and share link.
   */
  private async rebuiltAdhoc(
    ownerId: string,
    tourId: string,
    walk: ParsedWalk,
    replaces: readonly string[],
  ) {
    const gone = new Set(replaces);
    const kept = (await this.repo.listForTour(ownerId, tourId)).filter(
      (w) => !gone.has(w.id),
    );
    const parts = [
      ...kept.map((w) => ({
        name: w.name,
        startMs: w.started_at.getTime(),
        points: Activities.ActivityPoints.parse(w.points),
        sport: w.sport,
      })),
      {
        name: walk.track.name,
        startMs: Date.parse(walk.track.startedAt),
        points: walk.track.points,
        sport: walk.track.sport,
      },
    ].sort((a, b) => a.startMs - b.startMs);
    const name =
      parts.find((p) => /^gc/i.test(p.name ?? ""))?.name ??
      parts.find((p) => p.name)?.name ??
      null;
    const outing =
      parts.length === 1
        ? walk
        : await this.analyseTrack(
            ownerId,
            Activities.trackFromFixes(
              name,
              parts.flatMap((p) =>
                p.points.map(([t, lng, lat]) => ({
                  t: p.startMs + t * 1000,
                  lng,
                  lat,
                })),
              ),
            ),
          );
    const { ownerId: _owner, ...fields } = await this.adhocTour(
      ownerId,
      outing,
      storedStats(outing, new Map()),
      parts.every((p) => p.sport === "cycling") ? "cycling" : "walking",
    );
    return fields;
  }

  async listForTour(
    ownerId: string,
    tourId: string,
  ): Promise<Activities.ActivityDetail[]> {
    if (!(await this.tours.findById(ownerId, tourId)))
      throw new NotFoundException("Tour not found");
    return this.resolve(ownerId, await this.repo.listForTour(ownerId, tourId));
  }

  /**
   * Each walked tour's latest outing (FR-A3): the walks of its latest UTC
   * day together — two devices or a restarted recording are one outing —
   * counted by {@link Activities.outingStats}.
   */
  async outings(ownerId: string): Promise<Activities.TourOuting[]> {
    const walks = await this.resolveSummaries(
      ownerId,
      await this.repo.listSummaries(ownerId),
    );
    const latest = new Map<
      string,
      { day: string; visits: Activities.ActivityVisit[] }
    >();
    for (const w of walks) {
      const day = w.startedAt.slice(0, 10);
      const outing = latest.get(w.tourId);
      if (!outing) latest.set(w.tourId, { day, visits: [...w.stats.visits] });
      else if (outing.day === day) outing.visits.push(...w.stats.visits);
    }
    return [...latest].map(([tourId, o]) => ({
      tourId,
      day: o.day,
      ...Activities.outingStats(o.visits),
    }));
  }

  async get(ownerId: string, id: string): Promise<Activities.ActivityDetail> {
    const row = await this.repo.findById(ownerId, id);
    if (!row) throw new NotFoundException("Walk not found");
    return (await this.resolve(ownerId, [row]))[0]!;
  }

  /** Move a walk to another of the user's tours and/or change outcomes. */
  async update(
    ownerId: string,
    id: string,
    input: Activities.UpdateActivityInput,
  ): Promise<Activities.ActivityDetail> {
    const current = await this.repo.findById(ownerId, id);
    if (!current) throw new NotFoundException("Walk not found");
    if (input.tourId && !(await this.tours.findById(ownerId, input.tourId)))
      throw new NotFoundException("Tour not found");
    let stats: Activities.StoredActivityStats | undefined;
    if (input.outcomes) {
      const old = Activities.StoredActivityStats.parse(current.stats);
      const chosen = new Map(input.outcomes.map((o) => [o.cacheId, o.outcome]));
      stats = {
        ...old,
        visits: old.visits.map((v) => {
          const c = chosen.get(v.cacheId);
          if (c === undefined) return v;
          return { ...v, userOutcome: c === "auto" ? null : c };
        }),
      };
    }
    const row = await this.repo.update(ownerId, id, {
      ...(input.tourId ? { tourId: input.tourId } : {}),
      ...(stats ? { stats } : {}),
    });
    if (!row) throw new NotFoundException("Walk not found");
    return (await this.resolve(ownerId, [row]))[0]!;
  }

  async delete(ownerId: string, id: string): Promise<void> {
    if (!(await this.repo.delete(ownerId, id)))
      throw new NotFoundException("Walk not found");
  }

  /**
   * Walks as the API returns them: each visit's outcome resolved against the
   * user's finds and the caches' data dates now (one query for all walks), so
   * a sync after the walk shows up without touching the stored walk.
   */
  private async resolve(
    ownerId: string,
    rows: ActivityRow[],
  ): Promise<Activities.ActivityDetail[]> {
    const summaries = await this.resolveSummaries(ownerId, rows);
    return summaries.map((w, i) => ({
      ...w,
      points: Activities.ActivityPoints.parse(rows[i]!.points),
    }));
  }

  /** {@link resolve} without the tracks. */
  private async resolveSummaries(
    ownerId: string,
    rows: ActivityRow[],
  ): Promise<Activities.ActivitySummary[]> {
    const parsed = rows.map((r) => ({
      row: r,
      stats: Activities.StoredActivityStats.parse(r.stats),
    }));
    const ids = [
      ...new Set(parsed.flatMap((p) => p.stats.visits.map((v) => v.cacheId))),
    ];
    const states = new Map(
      (await this.repo.cacheStates(ownerId, ids)).map((c) => [
        Number(c.id),
        stateOf(c),
      ]),
    );
    const planned = await this.repo.tourCacheIds(ownerId, [
      ...new Set(rows.map((r) => r.tour_id)),
    ]);
    return parsed.map(({ row, stats }) => {
      const walk = {
        startedAtMs: row.started_at.getTime(),
        endedAtMs: row.ended_at.getTime(),
      };
      const onPlan = planned.get(row.tour_id) ?? new Set<number>();
      return {
        id: row.id,
        tourId: row.tour_id,
        name: row.name,
        source: row.source,
        sport: row.sport,
        startedAt: row.started_at.toISOString(),
        endedAt: row.ended_at.toISOString(),
        stats: {
          ...stats,
          // Stored whole, counted per tour: a later find, or a move to a
          // tour that plans the cache, brings a visit back.
          visits: stats.visits
            .map((v) => ({
              cacheId: v.cacheId,
              arriveS: v.arriveS,
              leaveS: v.leaveS,
              passed: v.passed,
              ...Activities.resolveVisitOutcome(v, states.get(v.cacheId), walk),
            }))
            .filter((v) => Activities.countsForTour(v, onPlan)),
        },
      };
    });
  }

  private async analyse(
    ownerId: string,
    gpx: string | Uint8Array,
  ): Promise<ParsedWalk> {
    const reading = await this.reader.readTrack(ownerId, gpx);
    if (reading.status === "unreadable")
      throw new BadRequestException(reading.message);
    const { track } = reading;
    if (track.points.length > MAX_POINTS)
      throw new BadRequestException("This walk is too long to import.");
    return this.analyseTrack(ownerId, track);
  }

  private async analyseTrack(
    ownerId: string,
    track: Activities.ParsedTrack,
  ): Promise<ParsedWalk> {
    const line = {
      type: "LineString" as const,
      coordinates: track.points.map((p): [number, number] => [p[1], p[2]]),
    };
    const near = await this.repo.cachesNear(
      ownerId,
      line,
      Activities.VISIT_RULES.radiusM,
    );
    const stats = Activities.computeTrackStats(
      track.points,
      near.map((c) => ({ id: Number(c.id), lng: c.lng, lat: c.lat })),
    );
    return { track, line, near, stats };
  }

  /** The place a walk is around. A failed lookup must not stop the import. */
  private async placeOf(walk: ParsedWalk): Promise<string | null> {
    try {
      return await this.places.resolvePlaceLabel(walk.line.coordinates);
    } catch (err) {
      // Not the message: a database error may quote the walk's positions.
      this.logger.debug(`place-label resolve failed: ${(err as Error).name}`);
      return null;
    }
  }

  /**
   * The tour a walk makes when it matches none of the user's tours (FR-A2):
   * the track is the route, the caches visited (not walked past) in visit
   * order are its caches, the start is its parking, named after the place most
   * of it is around (ADR-0036).
   */
  private async adhocTour(
    ownerId: string,
    walk: ParsedWalk,
    stats: Activities.StoredActivityStats,
    sport: Activities.ActivitySport,
  ) {
    const [lng, lat] = walk.line.coordinates[0]!;
    const visited = stats.visits.filter((v) => !v.passed);
    const byId = new Map(walk.near.map((c) => [Number(c.id), c]));
    const place = await this.placeOf(walk);
    const plan: Tours.StoredPlan = {
      orderedCacheIds: visited.map((v) => v.cacheId),
      droppedCacheIds: [],
      droppedCaches: [],
      polyline: walk.line,
      totals: {
        meters: stats.meters,
        seconds: stats.seconds,
        visitMinutes:
          Math.round(
            visited.reduce((s, v) => s + (v.leaveS - v.arriveS), 0) / 6,
          ) / 10,
      },
      parking: {
        type: "user",
        point: { type: "Point", coordinates: [lng, lat] },
        reason: "Start of the walk",
        fallback: false,
      },
      scoreBreakdown: {},
      legs: [],
      ...(place ? { placeLabel: place } : {}),
      caches: visited.map((v) => {
        const c = byId.get(v.cacheId)!;
        return {
          id: v.cacheId,
          code: c.code,
          type: c.type,
          name: c.name,
          location: { type: "Point", coordinates: [c.lng, c.lat] },
        };
      }),
    };
    const day = walk.track.startedAt.slice(0, 10);
    const kind = sport === "cycling" ? "Ride" : "Walk";
    return {
      ownerId,
      name: `${walk.track.name ?? (place ? `${kind} in ${place}` : kind)} · ${day}`.slice(
        0,
        120,
      ),
      startPoint: { lng, lat },
      parkingPoint: { lng, lat },
      cacheIds: plan.orderedCacheIds,
      totalMeters: stats.meters,
      totalSeconds: stats.seconds,
      geom: walk.line,
      scoreBreakdown: {},
      plan,
      origin: "adhoc" as const,
    };
  }
}

const { resolveVisitOutcome } = Activities;

/** A walk's statistics as stored, with any outcomes set by hand. */
function storedStats(
  walk: ParsedWalk,
  chosen: ReadonlyMap<number, Activities.VisitOutcome>,
): Activities.StoredActivityStats {
  const near = new Map(walk.near.map((c) => [Number(c.id), c]));
  const startedMs = Date.parse(walk.track.startedAt);
  return {
    statsVersion: Activities.STATS_VERSION,
    ...walk.stats,
    visits: walk.stats.visits.map((v) => ({
      ...storedVisit(v, near.get(v.cacheId)!, startedMs),
      userOutcome: chosen.get(v.cacheId) ?? null,
    })),
  };
}

/** Points sampled evenly from the walk, `[lng, lat]`, to match tours. */
function sampleOf(walk: ParsedWalk): [number, number][] {
  return sampleEvenly(walk.track.points, MATCH_SAMPLE).map(
    (p): [number, number] => [p[1], p[2]],
  );
}

/** A detected visit as stored: was the cache already found before the walk? */
function storedVisit(
  v: Activities.DetectedVisit,
  c: NearCacheRow,
  startedMs: number,
): Activities.StoredVisit {
  return {
    ...v,
    foundBefore: c.found_at !== null && c.found_at.getTime() < startedMs,
    userOutcome: null,
  };
}

function stateOf(c: {
  found_at: Date | null;
  data_at: Date | null;
}): Activities.CacheSyncState {
  return {
    foundAtMs: c.found_at?.getTime() ?? null,
    dataAtMs: c.data_at?.getTime() ?? null,
  };
}

function endOf(track: Activities.ParsedTrack): string {
  const last = track.points[track.points.length - 1]![0];
  return new Date(Date.parse(track.startedAt) + last * 1000).toISOString();
}

function sampleEvenly<T>(xs: readonly T[], n: number): T[] {
  if (xs.length <= n) return [...xs];
  return Array.from(
    { length: n },
    (_, i) => xs[Math.round((i * (xs.length - 1)) / (n - 1))]!,
  );
}
