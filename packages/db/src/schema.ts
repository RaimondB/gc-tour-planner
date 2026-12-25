// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Hand-maintained Kysely table typings. They mirror the schema in
// packages/db/migrations/. Keep migrations and these typings in lockstep;
// kysely-codegen will replace this file once the schema stabilizes.
//
// PostGIS types: a GEOGRAPHY(Point|LineString|Polygon) column is read back
// as the EWKB hex string by node-pg. Repositories convert with ST_AsGeoJSON
// in their SELECT lists, so this typing keeps the raw column as `string`
// — the typed shape (GeoJsonPoint, etc.) belongs in the repository layer.

import type { ColumnType, Generated, JSONColumnType } from "kysely";

/** PostGIS column shape — read as EWKB hex, written via spatial functions. */
type Geography = string;

export interface UsersTable {
  id: Generated<string>;
  email: string;
  display_name: string;
  password_hash: string | null;
  /** Google has confirmed the address (FR-P5b, migration 1790700000000). */
  email_confirmed: Generated<boolean>;
  is_admin: Generated<boolean>;
  /**
   * Public Geocaching account GUID (migration 1785000000000), passed to Lab2Gpx
   * as `userGuid` so Adventure Lab enrichment can fetch completion and cross off
   * finished adventures (FR-I19). NULL when unset. Not a credential.
   */
  gc_user_guid: ColumnType<
    string | null,
    string | null | undefined,
    string | null
  >;
  /**
   * Privacy-policy version the user was shown (FR-P13, migration
   * 1789000000000); NULL or older than the current version → one-time notice.
   */
  privacy_version_seen: ColumnType<
    string | null,
    string | null | undefined,
    string | null
  >;
  /**
   * Which finds count as found (ADR-0057, migration 1790400000001):
   * 'gctp' = all, 'official' = geocaching.com + Adventure Lab only.
   */
  found_source: Generated<"gctp" | "official">;
  created_at: Generated<Date>;
}

export interface CachesTable {
  id: Generated<number>;
  owner_id: string | null;
  source: string;
  source_id: string;
  code: string;
  type: string;
  name: string;
  /**
   * Effective coordinate the planner uses (migration 1779710000000): the
   * user-supplied solved coordinate when `solved`, otherwise the posted
   * coordinate. Every spatial query reads this column, so the solved-coords
   * feature lands entirely on the upload path.
   */
  location: Geography;
  /**
   * Raw coordinate from the most recent Pocket Query (original posted coord).
   * A normal PQ refreshes this but only writes `location` when `solved` is
   * false — so a routine re-upload never clobbers a solved coordinate. NULL
   * only for caches first seen via a solvedCoordinates upload. Used to revert
   * `location` when solved coords are removed. See migration 1779710000000.
   */
  published_location: ColumnType<
    Geography | null,
    Geography | null | undefined,
    Geography | null
  >;
  difficulty: ColumnType<
    string | null,
    string | number | null,
    string | number | null
  >;
  terrain: ColumnType<
    string | null,
    string | number | null,
    string | number | null
  >;
  size: string | null;
  archived: ColumnType<boolean, boolean | undefined, boolean>;
  /**
   * Cache owner temporarily disabled the cache (Groundspeak `available="False"
   * archived="False"`). Distinct from `archived` — the map renders disabled
   * caches with a "Z" overlay rather than hiding them. DB default FALSE so
   * insert is optional. See migration 1779660000000.
   */
  disabled: ColumnType<boolean, boolean | undefined, boolean>;
  /**
   * The <gpx><time> of the upload that last wrote this row. NULL for pre-PR2
   * rows (provenance unknown). Used by the upsert staleness guard so a stale
   * PQ replayed against a fresher dataset can't downgrade newer rows.
   */
  source_exported_at: ColumnType<
    Date | null,
    Date | null | undefined,
    Date | null
  >;
  /**
   * When the cache was judged probably archived (ADR-0058): a newer pocket
   * query of its area left it out. NULL = not judged so. Hidden like archived;
   * an import that refreshes the cache clears it.
   */
  probably_archived_at: ColumnType<
    Date | null,
    Date | null | undefined,
    Date | null
  >;
  /**
   * FR-F8 tool-hint keys (e.g. 'fishingRod', 'binoculars', 'magnet') parsed
   * from the cache description by `scanDescriptionHints`. Three-state
   * nullability:
   *   NULL                = never scanned (pre-PR3 row, or scan skipped).
   *                         Operator can back-fill via
   *                         `POST /admin/uploads/:id/reprocess` (FR-I9).
   *   `[]`                = scanned but no hints matched.
   *   `['fishingRod', …]` = scanned and matched at least one entry.
   * Read on every `listCaches` (small projection cost) but never used in a
   * WHERE clause — filtering is client-side. No index. See migration
   * 1779670000000.
   */
  description_hints: ColumnType<
    string[] | null,
    string[] | null | undefined,
    string[] | null
  >;
  /**
   * The cache's hint, plain text as a pocket query exports it. NULL = none, or
   * never imported with one. Read by id only (device cache file, FR-D2.6). See
   * migration 1790600000000.
   */
  hint: ColumnType<string | null, string | null | undefined, string | null>;
  /**
   * True when `location` holds a user-supplied solved/corrected coordinate
   * (Mystery puzzle solution or Multi final), set via a solvedCoordinates GPX
   * upload. DB default FALSE so insert is optional. Drives the "only solved
   * mysteries" filter. See migration 1779710000000.
   */
  solved: ColumnType<boolean, boolean | undefined, boolean>;
  /** When `solved` was first set TRUE. NULL while solved=FALSE. */
  solved_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  /**
   * When this cache was last scanned for landuse-polygon membership. NULL =
   * never scanned → `populate_cache_landuse_in_bbox` will (re)scan it; stamped
   * once scanned so steady-state discovery skips the spatial join. Reset to
   * NULL whenever the cache's `location` moves (its cache_landuse rows are
   * deleted in the same transaction). See migration 1779720000000.
   */
  landuse_scanned_at: ColumnType<
    Date | null,
    Date | null | undefined,
    Date | null
  >;
  last_seen_at: Generated<Date>;
  raw: JSONColumnType<Record<string, unknown>>;
  /**
   * Adventure Lab deep-link GUID (path segment of
   * `labs.geocaching.com/goto/<id>`). Shared by every stage of one Adventure, so
   * it both groups the stages and lets the UI link out to the Adventure (a stage
   * has no per-stage geocaching.com page and its `code` is a Lab2Gpx-synthetic
   * id). NULL for non-Adventure-Lab caches. See migration 1782000000000.
   */
  adventure_id: ColumnType<
    string | null,
    string | null | undefined,
    string | null
  >;
  /**
   * 1-based stage position within an Adventure Lab. "Stage N of M" display +
   * sequential routing. NULL for non-AL caches.
   */
  stage_sequence: ColumnType<
    number | null,
    number | null | undefined,
    number | null
  >;
  /**
   * Total stages in the Adventure (Lab2Gpx `stagesTotal`). The "M" in
   * "Stage N of M" and the denominator for tour completion. NULL for non-AL
   * caches. See migration 1783000000000.
   */
  stage_total: ColumnType<
    number | null,
    number | null | undefined,
    number | null
  >;
  /**
   * TRUE when the Adventure Lab must be completed in stage order (AL `IsLinear`).
   * NULL for non-AL caches.
   */
  adventure_sequential: ColumnType<
    boolean | null,
    boolean | null | undefined,
    boolean | null
  >;
}

export interface CacheAttributesTable {
  cache_id: number;
  attr_id: number;
  positive: boolean;
}

export interface AdditionalWaypointsTable {
  id: Generated<number>;
  cache_id: number;
  type: string;
  location: Geography;
  note: string | null;
}

export interface GpxUploadsTable {
  id: Generated<string>;
  owner_id: string;
  filename: string;
  parsed_count: ColumnType<number, number | undefined, number>;
  /** 'received' | 'parsed' | 'failed' — enforced in GpxService, not DB. */
  status: string;
  error: string | null;
  uploaded_at: Generated<Date>;
  /**
   * Size in bytes of the gzipped XML stored at /srv/uploads/{id}.gpx.gz.
   * NULL when no raw file is on disk (pre-feature rows or storage disabled).
   */
  raw_size_bytes: ColumnType<bigint | null, bigint | undefined, bigint | null>;
  /**
   * Lowercase-hex SHA-256 of the uncompressed XML bytes (64 chars). Used for
   * integrity check on reprocess + future dedupe. NULL when no raw file.
   */
  raw_sha256: ColumnType<string | null, string | undefined, string | null>;
  /**
   * The <gpx><time> of the PQ (when Groundspeak generated it). NULL when the
   * GPX had no <gpx><time> element. Copied onto each upserted cache's
   * `source_exported_at` at parse time. See migration 1779660000000.
   */
  exported_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
}

export interface CacheFindsTable {
  cache_id: number;
  user_id: string;
  found_at: Generated<Date>;
  /** 'manual' | 'gpx-finds-import' | 'adventure-lab' */
  source: string;
}

/**
 * View `effective_finds` (ADR-0057): the finds that count for each user under
 * their `found_source` choice. Read this, not `cache_finds`, to ask "found?".
 */
export interface EffectiveFindsView {
  cache_id: number;
  user_id: string;
  found_at: Date;
  source: string;
}

/**
 * Landuse polygons imported from a Geofabrik PBF via osm2pgsql (ADR-0009).
 * Schema is also declared in `infra/osm2pgsql/landuse.lua` — keep the two in
 * lockstep (osm2pgsql `--create` will drop and recreate this table on first
 * import, using the Lua definition as the source of truth).
 */
export interface LandusePolygonsTable {
  /** OSM id of the way or relation. */
  osm_id: number;
  /** 'w' (way) or 'r' (relation). */
  osm_type: string;
  /** Canonical kind from packages/shared/src/landuse. */
  kind: string;
  /**
   * OSM `name` of the feature, when tagged — a named park / forest / nature
   * reserve a tour can be labelled by (ADR-0036). NULL for the many unnamed
   * polygons. Migration `1786000000000_landuse_polygons_name.sql`.
   */
  name: string | null;
  /**
   * MultiPolygon (geometry, SRID 4326). osm2pgsql normalises closed ways
   * and multipolygon relations into MultiPolygon. Repositories use
   * ST_AsGeoJSON to read.
   */
  geom: string;
}

/**
 * Named OSM settlement nodes (place=city/town/village/hamlet/suburb) — the
 * source of a tour's "place" label, resolved by nearest-point along its route
 * (ADR-0036). Populated by the osm2pgsql pass that builds landuse_polygons;
 * schema declared in `infra/osm2pgsql/osm-features.lua` and
 * `packages/db/migrations/1786000000001_place_points.sql` — keep in lockstep.
 * Freshness shares `landuse_import_meta` (same osm2pgsql invocation).
 */
export interface PlacePointsTable {
  /** OSM node id. */
  osm_id: number;
  /** place kind: city | town | village | hamlet | suburb. */
  place: string;
  name: string;
  /** Best-effort integer population; NULL when untagged. Breaks ties. */
  population: number | null;
  /** Point geometry, SRID 4326. Repositories use ST_Distance/ST_AsGeoJSON. */
  geom: string;
}

/**
 * `amenity=parking` features ingested by the same osm2pgsql pass that
 * populates landuse_polygons (ADR-0011). One row per OSM node, closed
 * way, or multipolygon relation tagged `amenity=parking`.
 *
 * Schema declared in `infra/osm2pgsql/osm-features.lua` and
 * `packages/db/migrations/1779620000000_parking_facilities.sql` — keep
 * them in lockstep. Freshness shares `landuse_import_meta` (no separate
 * metadata row).
 */
export interface ParkingFacilitiesTable {
  osm_id: number;
  /** 'n' (node), 'w' (way), or 'r' (relation). */
  osm_type: string;
  /**
   * Untyped geometry — Point for nodes, MultiPolygon for ways/relations.
   * Repositories use ST_AsGeoJSON + ST_GeometryType to dispatch.
   */
  geom: string;
  /** Raw OSM `access` value: yes | customers | permit | private | no | … */
  access: string | null;
  /** Effective fee after `parking:condition` normalisation: yes | no | donation | NULL. */
  fee: string | null;
  /** OSM `parking` tag: surface | multi-storey | underground | … */
  parking_type: string | null;
  /** Best-effort integer parse of `capacity`. NULL when unparseable. */
  capacity: number | null;
  maxstay: string | null;
  supervised: string | null;
  opening_hours: string | null;
  surface: string | null;
  name: string | null;
}

/**
 * Quiet, car-accessible road ways (ADR-0012). Used to snap "nearest road"
 * tour-start parking candidates onto roads you can actually park-and-walk
 * from, then score them with the loop-aware selector.
 *
 * Schema declared in `infra/osm2pgsql/osm-features.lua` and
 * `packages/db/migrations/1779680000000_car_roads.sql` — keep them in
 * lockstep. Freshness shares `landuse_import_meta` (no separate metadata
 * row). Roads are ways only, so there is no `osm_type` column.
 *
 * The Lua applies the coarse class filter (highway IN the 5 eligible
 * classes); the fine filter (access / motor_vehicle / maxspeed_kmh /
 * service=driveway) runs at query time in `car-roads.repository.ts`.
 */
export interface CarRoadsTable {
  osm_id: number;
  /** LineString in 4326 (open ways). Repositories use ST_ClosestPoint. */
  geom: string;
  /** residential | living_street | unclassified | service | tertiary. */
  highway: string;
  /** Raw OSM `access`: yes | private | no | destination | … | NULL. */
  access: string | null;
  /** Raw OSM `motor_vehicle`: yes | no | private | … | NULL. */
  motor_vehicle: string | null;
  /** Pre-parsed km/h. NULL when absent/unparseable (kept by the filter). */
  maxspeed_kmh: number | null;
  /** `service` value (driveway | parking_aisle | …) for highway=service. */
  service: string | null;
  name: string | null;
}

/**
 * Single-row metadata table tracking the most recent landuse import +
 * replication run. `id` is constrained to 1 by a CHECK so jobs can
 * blindly UPSERT.
 */
export interface LanduseImportMetaTable {
  id: number;
  imported_at: Date;
  pbf_timestamp: Date | null;
  source_file: string | null;
  /** NULL until the first successful osm2pgsql-replication update. */
  replicated_at: Date | null;
  /** 'ok' or 'error: …'. NULL before any replication run. */
  replication_state: string | null;
}

export interface RouteLegsTable {
  from_cache_id: number;
  to_cache_id: number;
  /** 'foot' (MVP). Other profiles deferred. */
  profile: string;
  /** NULL when `source = 'noroute'` (DB CHECK). Required for 'table' + 'route'. */
  meters: ColumnType<
    string | null,
    string | number | null,
    string | number | null
  >;
  seconds: ColumnType<
    string | null,
    string | number | null,
    string | number | null
  >;
  /**
   * `'table'`   = cell came from OSRM /table (sparse matrix; no geometry).
   * `'route'`   = cell came from OSRM /route (full LineString in `geom`).
   * `'noroute'` = OSRM was asked but returned no route between the two
   *               points. Acts as a negative cache so cluster discovery
   *               doesn't re-ask OSRM for the same unreachable pair on
   *               every run. meters/seconds/geom are all NULL on these
   *               rows (DB CHECK).
   * Pass 2 upgrades a 'table' row to 'route' in place when it asks for getLeg.
   */
  source: string;
  /** NULL when `source = 'table'`. Required (DB CHECK) when `source = 'route'`. */
  geom: Geography | null;
  /**
   * Short hash of the OSRM extract that produced this row (see
   * infra/osrm/bootstrap.sh). Rows from a previous extract are ignored on
   * read — forces a re-fetch into the live extract's namespace.
   */
  osrm_version: ColumnType<string, string, string>;
  fetched_at: Generated<Date>;
}

/**
 * Membership materialisation: (cache_id, kind) rows for every kind the
 * cache sits inside. PK is (cache_id, kind), so a cache inside three
 * different forest polygons gets ONE row of kind='forest'. Populated
 * lazily on plan via `populate_cache_landuse_in_bbox(...)`.
 */
export interface CacheLanduseTable {
  cache_id: number;
  /** Canonical kind from packages/shared/src/landuse. */
  kind: string;
  computed_at: Generated<Date>;
}

/** Postgres enum `precompute_kind`. */
export type PrecomputeKind = "walking" | "landuse";

/** Postgres enum `precompute_state`. */
export type PrecomputeState = "pending" | "in_progress" | "fresh" | "failed";

/**
 * Tracks freshness of precompute jobs per (cache, kind). Written by the
 * walking-precompute and overpass-refresh processors, read by the admin
 * `/admin/precompute/*` endpoints. See docs/design/precompute.md.
 */
export interface CachePrecomputeStateTable {
  cache_id: number;
  kind: PrecomputeKind;
  state: PrecomputeState;
  /** NULL for kind='landuse' and for rows that have never reached 'fresh'. */
  osrm_version: string | null;
  /** NULL until the first successful run. */
  fetched_at: ColumnType<Date | null, Date | null, Date | null>;
  error_text: string | null;
  updated_at: ColumnType<Date, Date | undefined, Date>;
}

/**
 * Cartesian product of (caches × {walking, landuse}) LEFT JOIN
 * cache_precompute_state. `missing=true` marks (cache, kind) pairs that
 * have no row yet. Used by the admin summary + retrigger-stale endpoints.
 */
export interface CachePrecomputeStateView {
  cache_id: number;
  kind: PrecomputeKind;
  state: PrecomputeState | null;
  osrm_version: string | null;
  fetched_at: Date | null;
  error_text: string | null;
  updated_at: Date | null;
  missing: boolean;
}

/**
 * Saved landuse-weighted scoring profiles (M5-β). The planner reads the
 * `kinds` array and credits any cache sitting inside a `landuse_polygons`
 * row of one of those kinds. `owner_id IS NULL` rows are system profiles
 * visible to every user; non-null are per-user.
 *
 * Schema declared in
 * `packages/db/migrations/1779630000000_landuse_profiles.sql`.
 */
export interface LanduseProfilesTable {
  id: string;
  owner_id: string | null;
  name: string;
  description: string | null;
  /** JSON array of canonical kind strings (validated app-side). */
  kinds: string[];
  created_at: Date;
}

/**
 * Route profiles (FR-T19, ADR-0039). `settings` is the JSON of the versioned zod
 * `RouteProfileSettings` (validated app-side). owner_id NULL = system preset.
 * `packages/db/migrations/1787000000000_route_profiles.sql`.
 */
export interface RouteProfilesTable {
  id: Generated<string>;
  owner_id: string | null;
  name: string;
  description: string | null;
  settings: JSONColumnType<Record<string, unknown>>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/**
 * Saved tours (M6-γ, FR-P1/FR-P2). Typed columns back listing/sorting and
 * spatial queries; `plan` JSONB holds the full PlanResult + a denormalised
 * cache snapshot (StoredPlan in @gctp/shared) so a saved tour re-renders
 * without re-planning. `share_slug` stays NULL until M6-δ mints one.
 *
 * Schema declared in packages/db/migrations/1779730000000_tours.sql.
 */
export interface ToursTable {
  id: Generated<string>;
  owner_id: string;
  name: string;
  start_point: Geography;
  parking_point: Geography | null;
  /** BIGINT[] — node-pg reads/writes bigint[] as string[]. */
  cache_ids: string[];
  /** NUMERIC — node-pg reads as string; accepts number | string on write. */
  total_meters: ColumnType<string, string | number, string | number>;
  total_seconds: ColumnType<string, string | number, string | number>;
  geom: Geography;
  /** PlanResult.scoreBreakdown (Record<string, number>). */
  score_breakdown: JSONColumnType<Record<string, number>>;
  /** Full StoredPlan (PlanResult + cache snapshot). Validated app-side. */
  plan: JSONColumnType<Record<string, unknown>>;
  /** NULL until shared (M6-δ). UNIQUE provides the slug-lookup index. */
  share_slug: ColumnType<string | null, string | null, string | null>;
  /**
   * Client-captured WebP map snapshot (basemap + route overlay) for the offline
   * detail view and list thumbnail. NULL until saved/backfilled. node-pg
   * reads/writes BYTEA as a Buffer.
   */
  preview_image: ColumnType<Buffer | null, Buffer | null, Buffer | null>;
  /** MIME type of preview_image (the app writes `image/webp`). NULL until set. */
  preview_mime: ColumnType<string | null, string | null, string | null>;
  /**
   * 'planned' (saved from the planner) or 'adhoc' (made from an imported walk
   * that matched no tour, ADR-0044). `1790000000000_tours_origin.sql`.
   */
  origin: Generated<"planned" | "adhoc">;
  created_at: Generated<Date>;
  /** Set by trigger on every UPDATE (ADR-0053 freshness). */
  updated_at: Generated<Date>;
}

/**
 * Imported walks (FR-A1–FR-A5, ADR-0044): thinned track + computed stats, each
 * linked to a saved tour. Stored only with the "walks" consent.
 * `packages/db/migrations/1790000000001_activities.sql`.
 */
/** Synced walks the user deleted: never imported again (FR-A6, ADR-0052). */
export interface DismissedWalksTable {
  owner_id: string;
  source: string;
  external_id: string;
  dismissed_at: Generated<Date>;
}

export interface ActivitiesTable {
  id: Generated<string>;
  owner_id: string;
  tour_id: string;
  started_at: Date;
  ended_at: Date;
  source: "gpx" | "fit" | "device" | "garmin";
  /** Garmin's activity id for `source = 'garmin'` (ADR-0052), else null. */
  external_id: string | null;
  /** The recording carries heart rate (a worn device); the values aren't kept. */
  has_heart_rate: Generated<boolean>;
  /** Walked or cycled (`ActivitySport`); CHECK-constrained. */
  sport: Generated<"walking" | "cycling">;
  name: string | null;
  /** [[tOffsetS, lng, lat], …]. Validated app-side. */
  points: JSONColumnType<number[][]>;
  /** LineString (4326); write with ST_ fragments. */
  geom: Geography;
  /** ActivityStats in @gctp/shared. Validated app-side. */
  stats: JSONColumnType<Record<string, unknown>>;
  created_at: Generated<Date>;
  /** Set by trigger on every UPDATE (ADR-0053 freshness). */
  updated_at: Generated<Date>;
}

/**
 * Per-device bearer tokens (FR-D1, ADR-0043 §4). Only the SHA-256 of the token
 * is stored. `packages/db/migrations/1788000000000_device_tokens.sql`.
 */
export interface DeviceTokensTable {
  id: Generated<string>;
  user_id: string;
  name: string;
  token_hash: string;
  scopes: string[];
  created_at: Generated<Date>;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

/**
 * Pending device pairings (RFC 8628 device-code flow, FR-D1). Rows live until
 * the device collects its token or `expires_at` passes.
 * `packages/db/migrations/1788000000001_device_pairings.sql`.
 */
/** Covered regions (FR-R1, ADR-0054); replaced at api boot from the extract outlines. */
export interface CoverageAreasTable {
  region: string;
  name: string;
  geom: Geography;
  loaded_at: Generated<Date>;
}

/** Requests to support a region (FR-R2, ADR-0054): no account, given on consent. */
export interface RegionRequestsTable {
  id: Generated<string>;
  email: string;
  center: Geography;
  radius_m: number;
  withdraw_hash: string;
  consent_version: string;
  /** Share of the circle covered when it was made (0–1). */
  covered_at_request: Generated<number>;
  created_at: Generated<Date>;
}

export interface DevicePairingsTable {
  id: Generated<string>;
  device_code_hash: string;
  user_code: string;
  device_model: string | null;
  expires_at: Date;
  approved_by: string | null;
  device_name: string | null;
  created_at: Generated<Date>;
}

/**
 * Consent per purpose (FR-P14, ADR-0045). One row per grant; a purpose is
 * granted while a row with `withdrawn_at` NULL exists.
 * `packages/db/migrations/1789000000001_user_consents.sql`.
 */
export interface UserConsentsTable {
  id: Generated<string>;
  user_id: string;
  purpose: string;
  policy_version: string;
  granted_at: Generated<Date>;
  withdrawn_at: Date | null;
}

/**
 * Account-deletion journal (FR-P15, ADR-0045): ids of deleted accounts, so a
 * restored backup can delete them again; pruned after the backup retention.
 * `packages/db/migrations/1789000000002_account_deletions.sql`.
 */
export interface AccountDeletionsTable {
  user_id: string;
  deleted_at: Generated<Date>;
}

/**
 * One circle a user's Adventure Lab area sync fetched completely (FR-I22,
 * ADR-0049). Personal data; pruned after 60 days.
 * `packages/db/migrations/1789000000003_adventure_lab_sync_areas.sql`.
 */
export interface AdventureLabSyncAreasTable {
  id: Generated<string>;
  owner_id: string;
  /** PostGIS Polygon (4326); write with ST_ fragments, read as geometry. */
  area: unknown;
  synced_at: Generated<Date>;
}

export interface Database {
  users: UsersTable;
  caches: CachesTable;
  cache_attributes: CacheAttributesTable;
  additional_waypoints: AdditionalWaypointsTable;
  gpx_uploads: GpxUploadsTable;
  cache_finds: CacheFindsTable;
  effective_finds: EffectiveFindsView;
  landuse_polygons: LandusePolygonsTable;
  parking_facilities: ParkingFacilitiesTable;
  place_points: PlacePointsTable;
  car_roads: CarRoadsTable;
  landuse_import_meta: LanduseImportMetaTable;
  landuse_profiles: LanduseProfilesTable;
  route_profiles: RouteProfilesTable;
  route_legs: RouteLegsTable;
  tours: ToursTable;
  activities: ActivitiesTable;
  dismissed_walks: DismissedWalksTable;
  device_tokens: DeviceTokensTable;
  device_pairings: DevicePairingsTable;
  coverage_areas: CoverageAreasTable;
  region_requests: RegionRequestsTable;
  user_consents: UserConsentsTable;
  account_deletions: AccountDeletionsTable;
  adventure_lab_sync_areas: AdventureLabSyncAreasTable;
  cache_landuse: CacheLanduseTable;
  cache_precompute_state: CachePrecomputeStateTable;
  v_cache_precompute_state: CachePrecomputeStateView;
}
