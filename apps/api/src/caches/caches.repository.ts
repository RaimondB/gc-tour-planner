// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Inject, Injectable } from "@nestjs/common";
import { Caches } from "@gctp/shared";
import type { Database } from "@gctp/db";
import { type Kysely, sql } from "kysely";
import { KYSELY } from "../database/database.tokens.js";

export interface FindCachesParams {
  ownerId: string;
  center: [number, number];
  radiusM: number;
  types?: readonly Caches.CacheType[];
  /** AND-of-OR groups; an empty outer array means "no attribute filter". */
  attributeGroups?: readonly (readonly Caches.AttributeFilter[])[];
  /** When true, exclude caches the current user has logged as found. */
  excludeFound?: boolean;
  /**
   * Hard filter: cache must be inside at least one landuse_polygons polygon
   * whose `kind` is in this list. Relies on the OSM landuse cache being warm
   * for the relevant cells — the web app calls /landuse before /caches to
   * guarantee that.
   */
  contexts?: readonly string[];
  /**
   * Include caches the owner has temporarily disabled (FR-I10).
   * Default false — `listCaches` excludes them so the planner never
   * picks one as a visit target. The filter sidebar's "Show disabled"
   * chip flips this to true; the map then renders them at 50 %
   * opacity with a "Z" overlay.
   */
  includeDisabled?: boolean;
  /**
   * Include archived caches. Default false. No UI today; reserved
   * for a future debug overlay (archived caches are normally noise).
   */
  includeArchived?: boolean;
  /**
   * Exclude Mystery-type caches that have no solved coordinate. Other types
   * are unaffected. Implemented as `NOT (type='Mystery' AND solved=false)`.
   */
  solvedMysteriesOnly?: boolean;
  /**
   * Multi sub-type filter (FR-SF2). `"all"`/undefined = no narrowing. Applied
   * server-side (post-projection, via `classifyMulti(stageCount)`) so the
   * planner's cache pool matches the map.
   */
  multiSubtype?: Caches.MultiSubtypeFilter;
  /** Hide caches that require special equipment (FR-SF6). Server-side. */
  hideToolCaches?: boolean;
  /** D/T range (ADR-0039); unrated caches pass. */
  difficulty?: Caches.RatingRange;
  terrain?: Caches.RatingRange;
  /**
   * Exclude these specific cache ids from the result. Used by the discovery
   * pool to drop caches already in the user's saved tours (anti-join on the
   * union of `saved_tours.cache_ids`, ADR-0038) so discovery surfaces NEW
   * areas. Empty/undefined → no narrowing. Server-set only — never sourced
   * from the public CachesQuery wire (the map keeps showing saved caches).
   */
  excludeCacheIds?: readonly number[];
}

interface CacheRow {
  id: string;
  source: string;
  source_id: string;
  code: string;
  type: string;
  name: string;
  lng: number;
  lat: number;
  difficulty: string | null;
  terrain: string | null;
  size: string | null;
  archived: boolean;
  disabled: boolean;
  solved: boolean;
  /** ST_X/ST_Y of published_location; both null when not solved / unknown. */
  posted_lng: number | null;
  posted_lat: number | null;
  attribute_ids: number[];
  parking_lngs: number[];
  parking_lats: number[];
  found_by_me: boolean;
  /** Source of the raw find record (detail read only, ADR-0057). */
  find_source?: string | null;
  /** FR-SF1: COUNT of additional_waypoints rows with type='stages' for this cache. */
  stage_count: number;
  /**
   * FR-SF8: scanned hint keys; NULL when the row predates PR3 and was
   * never re-parsed. Empty array when scanned but nothing matched.
   */
  description_hints: string[] | null;
  /** Adventure Lab deep-link GUID; null for non-AL caches. */
  adventure_id: string | null;
  /** Adventure Lab stage position + total; null for non-AL caches. */
  stage_sequence: number | null;
  stage_total: number | null;
  /** True for a linear AL stage; false random-order; null non-AL. */
  adventure_sequential: boolean | null;
  data_date: string | null;
}

@Injectable()
export class CachesRepository {
  constructor(@Inject(KYSELY) private readonly db: Kysely<Database>) {}

  async find(p: FindCachesParams): Promise<Caches.CacheDTO[]> {
    const [lng, lat] = p.center;

    let q = this.db
      .selectFrom("caches as c")
      .select((eb) => [
        "c.id",
        "c.source",
        "c.source_id",
        "c.code",
        "c.type",
        "c.name",
        sql<number>`ST_X(c.location::geometry)`.as("lng"),
        sql<number>`ST_Y(c.location::geometry)`.as("lat"),
        "c.difficulty",
        "c.terrain",
        "c.size",
        "c.archived",
        "c.disabled",
        "c.solved",
        sql<number | null>`ST_X(c.published_location::geometry)`.as(
          "posted_lng",
        ),
        sql<number | null>`ST_Y(c.published_location::geometry)`.as(
          "posted_lat",
        ),
        eb
          .selectFrom("cache_attributes as a")
          .whereRef("a.cache_id", "=", "c.id")
          .where("a.positive", "=", true)
          .select(
            sql<
              number[]
            >`COALESCE(array_agg(a.attr_id ORDER BY a.attr_id), ARRAY[]::int[])`.as(
              "attribute_ids",
            ),
          )
          .as("attribute_ids"),
        eb
          .selectFrom("additional_waypoints as w")
          .whereRef("w.cache_id", "=", "c.id")
          .where("w.type", "=", "parking")
          .select(
            sql<
              number[]
            >`COALESCE(array_agg(ST_X(w.location::geometry)), ARRAY[]::float8[])`.as(
              "parking_lngs",
            ),
          )
          .as("parking_lngs"),
        eb
          .selectFrom("additional_waypoints as w")
          .whereRef("w.cache_id", "=", "c.id")
          .where("w.type", "=", "parking")
          .select(
            sql<
              number[]
            >`COALESCE(array_agg(ST_Y(w.location::geometry)), ARRAY[]::float8[])`.as(
              "parking_lats",
            ),
          )
          .as("parking_lats"),
        eb
          .exists(
            eb
              .selectFrom("effective_finds as f")
              .select(sql<number>`1`.as("one"))
              .whereRef("f.cache_id", "=", "c.id")
              .where("f.user_id", "=", p.ownerId),
          )
          .as("found_by_me"),
        // FR-SF1: count of 'stages' additional waypoints. The web's
        // FilterSidebar uses this to bucket Multis as mini (≤2) vs
        // full (≥3). Indexed by additional_waypoints_cache_idx.
        eb
          .selectFrom("additional_waypoints as w")
          .whereRef("w.cache_id", "=", "c.id")
          .where("w.type", "=", "stages")
          .select(sql<number>`COUNT(*)::int`.as("stage_count"))
          .as("stage_count"),
        "c.description_hints",
        "c.adventure_id",
        "c.stage_sequence",
        "c.stage_total",
        "c.adventure_sequential",
        sql<
          string | null
        >`to_char(COALESCE(c.source_exported_at, c.last_seen_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`.as(
          "data_date",
        ),
      ])
      .where("c.owner_id", "=", p.ownerId)
      .where(
        sql<boolean>`ST_DWithin(c.location, ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography, ${p.radiusM})`,
      );

    // FR-I10 default filter: hide archived + disabled unless the
    // caller asked otherwise. The partial index
    // `caches_owner_active_idx (owner_id) WHERE NOT archived AND NOT disabled`
    // supports this hot path.
    if (!p.includeArchived) {
      q = q.where("c.archived", "=", false);
      // Probably archived (ADR-0058) hides like archived.
      q = q.where("c.probably_archived_at", "is", null);
    }
    if (!p.includeDisabled) {
      q = q.where("c.disabled", "=", false);
    }

    if (p.excludeFound) {
      q = q.where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom("effective_finds as f")
              .select(sql<number>`1`.as("one"))
              .whereRef("f.cache_id", "=", "c.id")
              .where("f.user_id", "=", p.ownerId),
          ),
        ),
      );
    }

    if (p.excludeCacheIds && p.excludeCacheIds.length > 0) {
      // Anti-join against saved-tour caches (ADR-0038). `= ANY(array)` over the
      // PK is cheaper than a correlated NOT EXISTS; cast to bigint[] to match
      // the id column type.
      const excluded = p.excludeCacheIds;
      q = q.where(
        sql<boolean>`NOT (c.id = ANY(${sql.val(excluded)}::bigint[]))`,
      );
    }

    if (p.contexts && p.contexts.length > 0) {
      const contexts = p.contexts;
      q = q.where((eb) =>
        eb.exists(
          eb
            .selectFrom("landuse_polygons as l")
            .select(sql<number>`1`.as("one"))
            .where("l.kind", "in", contexts as unknown as string[])
            .where(sql<boolean>`ST_Contains(l.geom, c.location::geometry)`),
        ),
      );
    }

    if (p.types && p.types.length > 0) {
      q = q.where("c.type", "in", p.types as unknown as string[]);
    }

    // D/T range: unrated caches (e.g. Adventure Lab stages) pass. No index —
    // it narrows a set the spatial predicate has already bounded.
    if (p.difficulty) {
      const { min, max } = p.difficulty;
      q = q.where(
        sql<boolean>`(c.difficulty IS NULL OR c.difficulty BETWEEN ${min} AND ${max})`,
      );
    }
    if (p.terrain) {
      const { min, max } = p.terrain;
      q = q.where(
        sql<boolean>`(c.terrain IS NULL OR c.terrain BETWEEN ${min} AND ${max})`,
      );
    }

    // "Only solved mysteries": drop Mystery caches without a solved
    // coordinate; every other type passes through. Served by the partial
    // index `caches_owner_solved_idx` for the solved subset.
    if (p.solvedMysteriesOnly) {
      q = q.where(sql<boolean>`NOT (c.type = 'Mystery' AND c.solved = false)`);
    }

    if (p.attributeGroups && p.attributeGroups.length > 0) {
      for (const group of p.attributeGroups) {
        if (group.length === 0) continue;
        q = q.where((eb) =>
          eb.exists(
            eb
              .selectFrom("cache_attributes as ca")
              .select(sql<number>`1`.as("one"))
              .whereRef("ca.cache_id", "=", "c.id")
              .where((eb2) =>
                eb2.or(
                  group.map((f) =>
                    eb2.and([
                      eb2("ca.attr_id", "=", f.id),
                      eb2("ca.positive", "=", f.positive),
                    ]),
                  ),
                ),
              ),
          ),
        );
      }
    }

    const rows = (await q.execute()) as unknown as CacheRow[];

    const dtos = rows.map<Caches.CacheDTO>((r) => {
      const parking: Caches.CacheDTO["parkingPoints"] = [];
      const lngs = r.parking_lngs ?? [];
      const lats = r.parking_lats ?? [];
      for (let i = 0; i < lngs.length && i < lats.length; i += 1) {
        const plng = lngs[i];
        const plat = lats[i];
        if (typeof plng === "number" && typeof plat === "number")
          parking.push([plng, plat]);
      }

      return {
        id: Number(r.id),
        source: r.source,
        sourceId: r.source_id,
        code: r.code,
        type: r.type as Caches.CacheType,
        name: r.name,
        location: { type: "Point", coordinates: [r.lng, r.lat] },
        difficulty: r.difficulty === null ? null : Number(r.difficulty),
        terrain: r.terrain === null ? null : Number(r.terrain),
        size: r.size,
        archived: r.archived,
        disabled: r.disabled,
        solved: r.solved,
        postedLocation:
          typeof r.posted_lng === "number" && typeof r.posted_lat === "number"
            ? { type: "Point", coordinates: [r.posted_lng, r.posted_lat] }
            : null,
        attributeIds: r.attribute_ids ?? [],
        parkingPoints: parking,
        foundByMe: Boolean(r.found_by_me),
        findSource: null,
        stageCount: r.stage_count ?? 0,
        // NULL `description_hints` (pre-PR3 rows) maps to an empty
        // array on the DTO. The web layer can't tell "never scanned"
        // apart from "scanned, no hits" — that distinction stays in
        // the DB so the admin reprocess flow can spot back-fill
        // targets via WHERE description_hints IS NULL.
        descriptionHints: r.description_hints ?? [],
        adventureId: r.adventure_id,
        stageSequence: r.stage_sequence,
        stageTotal: r.stage_total,
        adventureSequential: r.adventure_sequential,
        dataDate: r.data_date,
      };
    });

    // FR-SF2 / FR-SF6 applied server-side (post-projection — they need
    // stageCount + attribute/hint data) so the planner's discovery pool, which
    // calls this same method, matches exactly what the map shows. Type and
    // spatial filters already ran in SQL above.
    let result = dtos;
    if (p.hideToolCaches) {
      result = result.filter(
        (c) => !Caches.hasToolRequirement(c.attributeIds, c.descriptionHints),
      );
    }
    if (p.multiSubtype && p.multiSubtype !== "all") {
      const want = p.multiSubtype;
      result = result.filter(
        (c) =>
          c.type !== "Multi" || Caches.classifyMulti(c.stageCount) === want,
      );
    }
    return result;
  }

  /**
   * Idempotent mark-as-found for a single cache. Returns true if a new row
   * was written, false if the cache was already marked.
   */
  async markFound(userId: string, cacheId: number): Promise<boolean> {
    const rows = await this.db
      .insertInto("cache_finds")
      .values({ cache_id: cacheId, user_id: userId, source: "manual" })
      .onConflict((oc) => oc.columns(["cache_id", "user_id"]).doNothing())
      .returning("cache_id")
      .execute();
    return rows.length > 0;
  }

  async unmarkFound(userId: string, cacheId: number): Promise<boolean> {
    const rows = await this.db
      .deleteFrom("cache_finds")
      .where("cache_id", "=", cacheId)
      .where("user_id", "=", userId)
      .returning("cache_id")
      .execute();
    return rows.length > 0;
  }

  /**
   * Idempotently mark the user's caches with the given `code`s as found
   * (FR-I19 Adventure Lab completion cross-off). Owner-scoped — resolves codes
   * to the caller's own cache rows only — and additive: it never removes a find
   * (so a manual find is preserved). Returns the number of new finds inserted.
   */
  async markFoundByCodes(
    userId: string,
    codes: readonly string[],
    source = "adventure-lab",
  ): Promise<number> {
    if (codes.length === 0) return 0;
    const ids = await this.db
      .selectFrom("caches")
      .select("id")
      .where("owner_id", "=", userId)
      .where("code", "in", codes as string[])
      .execute();
    if (ids.length === 0) return 0;
    const rows = await this.db
      .insertInto("cache_finds")
      .values(ids.map((r) => ({ cache_id: r.id, user_id: userId, source })))
      // An official find takes over a find marked in GCTP, so it still counts
      // when the user counts official finds only (ADR-0057).
      .onConflict((oc) =>
        oc
          .columns(["cache_id", "user_id"])
          .doUpdateSet({ source: (eb) => eb.ref("excluded.source") })
          .where("cache_finds.source", "=", "manual"),
      )
      .returning(sql<boolean>`(xmax = 0)`.as("inserted"))
      .execute();
    return rows.filter((r) => r.inserted).length;
  }

  /**
   * Remove a cache's solved coordinate: revert `location` to the posted coord
   * (`COALESCE(published_location, location)` — when the cache was first seen
   * via a solved upload there's no posted coord to fall back to, so `location`
   * stays put) and clear the solved flag. Owner-scoped and idempotent.
   *
   * Reverting `location` moves the cache, so its location-derived precompute
   * is invalidated in the same transaction (route_legs both directions +
   * cache_landuse); the caller re-warms via the walking-precompute queue.
   * Returns true when a solved row was actually cleared.
   */
  async clearSolved(userId: string, cacheId: number): Promise<boolean> {
    return this.db.transaction().execute(async (tx) => {
      const reverted = await tx
        .updateTable("caches")
        .set({
          solved: false,
          solved_at: null,
          location: sql<string>`COALESCE(published_location, location)`,
          // Location moved → its landuse membership is stale and deleted below;
          // reset the scan stamp so the next populate re-scans it (1779720000000).
          landuse_scanned_at: null,
        })
        .where("id", "=", cacheId)
        .where("owner_id", "=", userId)
        .where("solved", "=", true)
        .returning("id")
        .executeTakeFirst();
      if (!reverted) return false;

      await tx
        .deleteFrom("route_legs")
        .where((eb) =>
          eb.or([
            eb("from_cache_id", "=", cacheId),
            eb("to_cache_id", "=", cacheId),
          ]),
        )
        .execute();
      await tx
        .deleteFrom("cache_landuse")
        .where("cache_id", "=", cacheId)
        .execute();
      return true;
    });
  }

  /**
   * Fetch a specific set of caches by id, restricted to caches the user owns
   * (or world-readable public-source rows once those land in M7). Returns one
   * `CacheDTO` per id found; the caller decides whether a partial result is
   * acceptable. Re-uses the same projection as `find` so consumers see the
   * same shape (including parkingPoints + foundByMe).
   */
  async findByIds(
    userId: string,
    ids: readonly number[],
  ): Promise<Caches.CacheDTO[]> {
    if (ids.length === 0) return [];

    const rows = (await this.db
      .selectFrom("caches as c")
      .select((eb) => [
        "c.id",
        "c.source",
        "c.source_id",
        "c.code",
        "c.type",
        "c.name",
        sql<number>`ST_X(c.location::geometry)`.as("lng"),
        sql<number>`ST_Y(c.location::geometry)`.as("lat"),
        "c.difficulty",
        "c.terrain",
        "c.size",
        "c.archived",
        "c.disabled",
        "c.solved",
        sql<number | null>`ST_X(c.published_location::geometry)`.as(
          "posted_lng",
        ),
        sql<number | null>`ST_Y(c.published_location::geometry)`.as(
          "posted_lat",
        ),
        eb
          .selectFrom("cache_attributes as a")
          .whereRef("a.cache_id", "=", "c.id")
          .where("a.positive", "=", true)
          .select(
            sql<
              number[]
            >`COALESCE(array_agg(a.attr_id ORDER BY a.attr_id), ARRAY[]::int[])`.as(
              "attribute_ids",
            ),
          )
          .as("attribute_ids"),
        eb
          .selectFrom("additional_waypoints as w")
          .whereRef("w.cache_id", "=", "c.id")
          .where("w.type", "=", "parking")
          .select(
            sql<
              number[]
            >`COALESCE(array_agg(ST_X(w.location::geometry)), ARRAY[]::float8[])`.as(
              "parking_lngs",
            ),
          )
          .as("parking_lngs"),
        eb
          .selectFrom("additional_waypoints as w")
          .whereRef("w.cache_id", "=", "c.id")
          .where("w.type", "=", "parking")
          .select(
            sql<
              number[]
            >`COALESCE(array_agg(ST_Y(w.location::geometry)), ARRAY[]::float8[])`.as(
              "parking_lats",
            ),
          )
          .as("parking_lats"),
        eb
          .exists(
            eb
              .selectFrom("effective_finds as f")
              .select(sql<number>`1`.as("one"))
              .whereRef("f.cache_id", "=", "c.id")
              .where("f.user_id", "=", userId),
          )
          .as("found_by_me"),
        // Where the user's find record comes from, whatever counts as found
        // (ADR-0057) — the popup says "marked in GCTP only" or "official".
        eb
          .selectFrom("cache_finds as rf")
          .select("rf.source")
          .whereRef("rf.cache_id", "=", "c.id")
          .where("rf.user_id", "=", userId)
          .as("find_source"),
        // FR-SF1: same `stage_count` subquery as in `find()`. The
        // planner consumes `findByIds()` results to assemble the
        // chosen cluster — `stageCount` shows up on the tour stops
        // for the popup label.
        eb
          .selectFrom("additional_waypoints as w")
          .whereRef("w.cache_id", "=", "c.id")
          .where("w.type", "=", "stages")
          .select(sql<number>`COUNT(*)::int`.as("stage_count"))
          .as("stage_count"),
        "c.description_hints",
        "c.adventure_id",
        "c.stage_sequence",
        "c.stage_total",
        "c.adventure_sequential",
        sql<
          string | null
        >`to_char(COALESCE(c.source_exported_at, c.last_seen_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`.as(
          "data_date",
        ),
      ])
      .where("c.owner_id", "=", userId)
      .where("c.id", "in", ids as unknown as number[])
      .execute()) as unknown as CacheRow[];

    return rows.map<Caches.CacheDTO>((r) => {
      const parking: Caches.CacheDTO["parkingPoints"] = [];
      const lngs = r.parking_lngs ?? [];
      const lats = r.parking_lats ?? [];
      for (let i = 0; i < lngs.length && i < lats.length; i += 1) {
        const plng = lngs[i];
        const plat = lats[i];
        if (typeof plng === "number" && typeof plat === "number")
          parking.push([plng, plat]);
      }
      return {
        id: Number(r.id),
        source: r.source,
        sourceId: r.source_id,
        code: r.code,
        type: r.type as Caches.CacheType,
        name: r.name,
        location: { type: "Point", coordinates: [r.lng, r.lat] },
        difficulty: r.difficulty === null ? null : Number(r.difficulty),
        terrain: r.terrain === null ? null : Number(r.terrain),
        size: r.size,
        archived: r.archived,
        disabled: r.disabled,
        solved: r.solved,
        postedLocation:
          typeof r.posted_lng === "number" && typeof r.posted_lat === "number"
            ? { type: "Point", coordinates: [r.posted_lng, r.posted_lat] }
            : null,
        attributeIds: r.attribute_ids ?? [],
        parkingPoints: parking,
        foundByMe: Boolean(r.found_by_me),
        findSource: findSource(r.find_source),
        stageCount: r.stage_count ?? 0,
        // NULL `description_hints` (pre-PR3 rows) maps to an empty
        // array on the DTO. The web layer can't tell "never scanned"
        // apart from "scanned, no hits" — that distinction stays in
        // the DB so the admin reprocess flow can spot back-fill
        // targets via WHERE description_hints IS NULL.
        descriptionHints: r.description_hints ?? [],
        adventureId: r.adventure_id,
        stageSequence: r.stage_sequence,
        stageTotal: r.stage_total,
        adventureSequential: r.adventure_sequential,
        dataDate: r.data_date,
      };
    });
  }

  /**
   * The hints of these caches, owner-scoped (FR-D2.6): id → hint, only for
   * caches that have one. Separate from findByIds so the hint text doesn't
   * travel with every cache DTO.
   */
  async findHints(
    userId: string,
    ids: readonly number[],
  ): Promise<Map<number, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .selectFrom("caches")
      .select(["id", "hint"])
      .where("owner_id", "=", userId)
      .where("id", "in", ids as unknown as number[])
      .where("hint", "is not", null)
      .execute();
    return new Map(rows.map((r) => [Number(r.id), r.hint as string]));
  }

  /**
   * FR-I16: all (non-archived) stages of the given Adventure Labs owned by this
   * user — used to "pull in" an adventure's missing stages so the solver can
   * keep adventures complete. Resolves ids via the partial
   * `caches_adventure_id_idx`, then reuses `findByIds` for the full DTO shape.
   */
  async findAdventureStages(
    userId: string,
    adventureIds: readonly string[],
  ): Promise<Caches.CacheDTO[]> {
    if (adventureIds.length === 0) return [];
    const rows = await this.db
      .selectFrom("caches")
      .select("id")
      .where("owner_id", "=", userId)
      .where("adventure_id", "in", adventureIds as unknown as string[])
      .where("archived", "=", false)
      .execute();
    return this.findByIds(
      userId,
      rows.map((r) => Number(r.id)),
    );
  }

  /**
   * Walking-precompute support: for every adventure that *any* of `cacheIds`
   * belongs to, return all of that adventure's stage ids owned by this user
   * (grouped by `adventure_id`). The precompute job uses this to guarantee the
   * full pairwise stage→stage walking matrix for a touched adventure — a single
   * imported/relocated stage pulls in every sibling, so atomic-adventure routing
   * is always cache-warm and no stage is left without edges. One round trip via
   * the partial `caches_adventure_id_idx`. Archived stages are included on
   * purpose: they can still appear in a plan's selected cluster.
   */
  async findAdventureGroupsForCaches(
    ownerId: string,
    cacheIds: readonly number[],
  ): Promise<Array<{ adventureId: string; stageIds: number[] }>> {
    if (cacheIds.length === 0) return [];
    const rows = await this.db
      .selectFrom("caches")
      .select(["id", "adventure_id"])
      .where("owner_id", "=", ownerId)
      .where("adventure_id", "is not", null)
      .where("adventure_id", "<>", "")
      .where("adventure_id", "in", (qb) =>
        qb
          .selectFrom("caches")
          .select("adventure_id")
          .where("owner_id", "=", ownerId)
          .where("id", "in", cacheIds)
          .where("adventure_id", "is not", null)
          .where("adventure_id", "<>", ""),
      )
      .execute();
    const byAdventure = new Map<string, number[]>();
    for (const r of rows) {
      const advId = r.adventure_id!;
      const list = byAdventure.get(advId);
      if (list) list.push(Number(r.id));
      else byAdventure.set(advId, [Number(r.id)]);
    }
    return Array.from(byAdventure.entries()).map(([adventureId, stageIds]) => ({
      adventureId,
      stageIds,
    }));
  }

  /**
   * FR-I17: Adventure Lab stages that carry stage metadata (so they were
   * imported as AL stages) but have no `adventure_id` — typically older uploads
   * from a Lab2Gpx GPX whose `<url>` lacked the `goto/<guid>` deep-link, leaving
   * the planner unable to group them as one adventure. Returns just what the
   * backfill needs: id + code (the LC source code, our match key against a fresh
   * Lab2Gpx fetch), the human name (its `<title> : S{n} …` prefix groups stages
   * of one adventure), and coordinates (to centre the re-fetch).
   */
  async findAlStagesMissingAdventureId(
    userId: string,
  ): Promise<
    Array<{ id: number; code: string; name: string; lng: number; lat: number }>
  > {
    const rows = await sql<{
      id: string;
      code: string;
      name: string;
      lng: number;
      lat: number;
    }>`
      SELECT id, code, name,
             ST_X(location::geometry) AS lng,
             ST_Y(location::geometry) AS lat
      FROM caches
      WHERE owner_id = ${userId}
        AND type = 'Adventure Lab'
        AND stage_sequence IS NOT NULL
        AND (adventure_id IS NULL OR adventure_id = '')
    `.execute(this.db);
    return rows.rows.map((r) => ({
      id: Number(r.id),
      code: r.code,
      name: r.name,
      lng: Number(r.lng),
      lat: Number(r.lat),
    }));
  }

  /**
   * FR-I17 dedup: remove duplicate Adventure Lab stage rows for one owner — the
   * same adventure imported under two Lab2Gpx code schemes (separator vs not)
   * leaves two rows per `(adventure_id, stage_sequence)`. Keep one (prefer the
   * non-hyphenated code = the enricher's current scheme, then lowest id). Mirror
   * of migration 1784 but owner-scoped, run at the end of the backfill so the
   * stages whose `adventure_id` it just filled get deduped too. Tours, walks
   * and finds are repointed to the kept row first (`relink_cache_refs`,
   * migration 1790400000000); the other FKs cascade. Returns the number of
   * rows deleted.
   */
  async dedupAdventureStages(userId: string): Promise<number> {
    return this.db.transaction().execute(async (trx) => {
      const dups = sql`
        SELECT id,
               first_value(id) OVER w AS keep_id,
               row_number() OVER w AS rn
        FROM caches
        WHERE owner_id = ${userId}
          AND type = 'Adventure Lab'
          AND adventure_id IS NOT NULL AND adventure_id <> ''
          AND stage_sequence IS NOT NULL
        WINDOW w AS (
          PARTITION BY owner_id, adventure_id, stage_sequence
          ORDER BY (code ~ '-[0-9]+$') ASC, id ASC
        )
      `;
      // Saved tours, walks and finds follow the stage to the row we keep
      // (ADR-0056) — otherwise they point at a deleted id.
      await sql`
        SELECT relink_cache_refs(${userId}::uuid, d.id, d.keep_id)
        FROM (${dups}) d WHERE d.rn > 1
      `.execute(trx);
      const res = await sql`
        DELETE FROM caches c
        USING (${dups}) d
        WHERE c.id = d.id AND d.rn > 1
      `.execute(trx);
      return Number(res.numAffectedRows ?? 0n);
    });
  }

  /**
   * FR-I17 backfill: set `adventure_id` on a cache only when it's currently
   * missing, matched by owner + LC `code`. Returns the number of rows updated
   * (0 or 1), so a re-fetch that doesn't resolve a code is a safe no-op.
   */
  async setAdventureIdIfMissing(
    userId: string,
    code: string,
    adventureId: string,
  ): Promise<number> {
    const res = await this.db
      .updateTable("caches")
      .set({ adventure_id: adventureId })
      .where("owner_id", "=", userId)
      .where("code", "=", code)
      .where((eb) =>
        eb.or([eb("adventure_id", "is", null), eb("adventure_id", "=", "")]),
      )
      .executeTakeFirst();
    return Number(res.numUpdatedRows ?? 0n);
  }

  /**
   * FR-I17 backfill: same as {@link setAdventureIdIfMissing} but matched by cache
   * `id` — used when the stored stage's `code` doesn't match the fresh Lab2Gpx
   * fetch (a different code scheme) and we resolved its id by coordinate instead.
   */
  async setAdventureIdByIdIfMissing(
    userId: string,
    id: number,
    adventureId: string,
  ): Promise<number> {
    const res = await this.db
      .updateTable("caches")
      .set({ adventure_id: adventureId })
      .where("owner_id", "=", userId)
      .where("id", "=", id)
      .where((eb) =>
        eb.or([eb("adventure_id", "is", null), eb("adventure_id", "=", "")]),
      )
      .executeTakeFirst();
    return Number(res.numUpdatedRows ?? 0n);
  }

  /**
   * Pass 1 sparse-matrix support: for each origin cache id, return its
   * `k` Haversine-nearest neighbours within `radiusM`, owned by the same user.
   *
   * Uses PostGIS `<->` (KNN operator) under a GiST index
   * (`caches_location_gist`), so the per-origin cost is sub-linear in pool size.
   * Caller is expected to over-fetch (3 × target k) and re-rank against OSRM
   * walking distance — Haversine-NN alone misses caches that are closest on
   * foot but separated from a closer-by-crow's-flight cache by an unwalkable
   * barrier.
   *
   * Batched as a single CROSS JOIN LATERAL: one DB round-trip for the whole
   * origin set, with the correlated `o.location <-> neighbor.location` KNN scan
   * running once per origin INSIDE the query (still index-backed). This is the
   * optimisation the old per-origin loop flagged: profiling discovery showed
   * `nearestNeighbors` dominated the Pass-1 wall-clock — not OSRM as assumed —
   * because it issued one round-trip per origin (~2.5 ms × N). A 162-origin
   * pool went from ~400 ms to ~30 ms (the index scan was never the cost; the
   * serialised round-trips were). See the discovery-timing bench.
   */
  async nearestNeighbors(
    ownerId: string,
    originIds: readonly number[],
    k: number,
    radiusM: number,
  ): Promise<Array<{ fromCacheId: number; toCacheId: number }>> {
    if (originIds.length === 0 || k <= 0) return [];
    const result = await sql<{ origin_id: string; neighbor_id: string }>`
      SELECT o.id AS origin_id, n.neighbor_id
      FROM caches o
      CROSS JOIN LATERAL (
        SELECT neighbor.id AS neighbor_id
        FROM caches neighbor
        WHERE neighbor.owner_id = ${ownerId}
          AND neighbor.id <> o.id
          AND ST_DWithin(o.location, neighbor.location, ${radiusM})
        ORDER BY o.location <-> neighbor.location
        LIMIT ${k}
      ) n
      WHERE o.id = ANY(${sql.val(originIds)}::bigint[])
        AND o.owner_id = ${ownerId}
    `.execute(this.db);
    return result.rows.map((r) => ({
      fromCacheId: Number(r.origin_id),
      toCacheId: Number(r.neighbor_id),
    }));
  }

  /**
   * Location + data date of the owner's caches in a bbox, for the data-age
   * overlay (FR-I22). Same population as the default map: no archived,
   * disabled or found caches, and no Adventure Lab stages (judged by sync
   * coverage instead). The geography `&&` uses `caches_location_gist`; it may
   * return a few points just outside the box, which the caller tolerates.
   */
  async freshnessPoints(
    ownerId: string,
    bbox: { west: number; south: number; east: number; north: number },
  ): Promise<Array<{ lng: number; lat: number; dataDate: string }>> {
    const result = await sql<{ lng: number; lat: number; data_date: string }>`
      SELECT ST_X(c.location::geometry) AS lng,
             ST_Y(c.location::geometry) AS lat,
             to_char(COALESCE(c.source_exported_at, c.last_seen_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS data_date
      FROM caches c
      WHERE c.owner_id = ${ownerId}
        AND c.location && ST_MakeEnvelope(${bbox.west}, ${bbox.south}, ${bbox.east}, ${bbox.north}, 4326)::geography
        AND c.type <> 'Adventure Lab'
        AND NOT c.archived
        AND c.probably_archived_at IS NULL
        AND NOT c.disabled
        AND NOT EXISTS (
          SELECT 1 FROM effective_finds f WHERE f.cache_id = c.id AND f.user_id = ${ownerId}
        )
    `.execute(this.db);
    return result.rows.map((r) => ({
      lng: Number(r.lng),
      lat: Number(r.lat),
      dataDate: r.data_date,
    }));
  }

  /** Quick sanity check used by /caches/:id/finds — ensures the cache exists and belongs to this user. */
  async existsForOwner(userId: string, cacheId: number): Promise<boolean> {
    const row = await this.db
      .selectFrom("caches")
      .select("id")
      .where("id", "=", cacheId)
      .where("owner_id", "=", userId)
      .executeTakeFirst();
    return !!row;
  }
}

/** A find record's source on the wire; unknown values read as null. */
function findSource(v: string | null | undefined): Caches.FindSource | null {
  const parsed = Caches.FindSource.safeParse(v);
  return parsed.success ? parsed.data : null;
}
