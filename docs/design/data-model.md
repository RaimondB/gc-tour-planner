# Data model (Postgres + PostGIS)

Migrations live in `packages/db/migrations/` as plain SQL (`node-pg-migrate`). Kysely types are generated from the same schema.

## Core tables

```sql
-- 0001_init.sql (sketch)

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;  -- for gen_random_uuid()

CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         CITEXT UNIQUE NOT NULL,
  display_name  TEXT NOT NULL,
  password_hash TEXT,                          -- nullable: OAuth-only users
  email_confirmed BOOLEAN NOT NULL DEFAULT FALSE, -- by Google (FR-P5b, 1790700000000)
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE caches (
  id           BIGSERIAL PRIMARY KEY,
  owner_id     UUID REFERENCES users(id) ON DELETE CASCADE,   -- nullable for public-source rows
  source       TEXT NOT NULL,                                 -- 'gpx', 'okapi:<node>', 'gc-com'
  source_id    TEXT NOT NULL,                                 -- e.g. cache code 'GC12345'
  code         TEXT NOT NULL,
  type         TEXT NOT NULL,                                 -- Traditional, Multi, Mystery, ...
  name         TEXT NOT NULL,
  -- The EFFECTIVE coordinate the planner uses: a user-supplied solved
  -- coordinate when solved=TRUE, otherwise the posted coordinate. ALL spatial
  -- queries (radius, clustering, walking-graph, landuse) read this column, so
  -- the FR-I13 solved-coords feature lands entirely on the upload path.
  location     GEOGRAPHY(Point, 4326) NOT NULL,
  -- FR-I13: the raw coordinate from the most recent Pocket Query (original
  -- posted coord). A normal PQ refreshes it but only writes `location` when
  -- NOT solved; a solved upload writes `location` + solved and never touches
  -- this. NULL only for caches first seen via a solved upload. Lets "remove
  -- solved coordinates" revert location = COALESCE(published_location, location).
  published_location GEOGRAPHY(Point, 4326),
  -- FR-I13: TRUE when `location` holds a user-supplied solved/corrected coord
  -- (Mystery solution or Multi final), set via a solvedCoordinates upload.
  solved       BOOLEAN NOT NULL DEFAULT FALSE,
  solved_at    TIMESTAMPTZ,
  difficulty   NUMERIC(2,1),
  terrain      NUMERIC(2,1),
  size         TEXT,
  archived     BOOLEAN NOT NULL DEFAULT FALSE,
  -- FR-I10: temp-disabled by owner (Groundspeak: available="False"
  -- with archived="False"). Distinct from archived. Map renders at
  -- 50 % opacity with a "Z" overlay when shown.
  disabled     BOOLEAN NOT NULL DEFAULT FALSE,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- FR-I10 staleness guard: the <gpx><time> of the upload that last
  -- wrote this row. NULL = pre-PR2 (provenance unknown, guard treats
  -- as "always allow update").
  source_exported_at TIMESTAMPTZ,
  -- Adventure Lab metadata (NULL for every non-Adventure-Lab cache). A stage of
  -- an Adventure enters as type='Adventure Lab'; these carry the adventure-level
  -- facts the generic shape can't. adventure_id is the DEEP-LINK GUID (path
  -- segment of labs.geocaching.com/goto/<id>) — shared by all stages of one
  -- Adventure, so it groups them AND drives the "open in Adventure Lab" link
  -- (note: NOT the AL API adventure Id; only the deep-link GUID resolves on
  -- /goto/). stage_sequence (1-based, from <urlname> "S{n}") + stage_total (from
  -- <lab2gpx:stagesTotal>) drive the numbered "S{n}" map label, the popup
  -- "Stage N of M", and the per-tour completion check. adventure_sequential
  -- (IsLinear) is reserved for the planner's sequential-ordering pass.
  adventure_id         TEXT,
  stage_sequence       SMALLINT,
  stage_total          SMALLINT,
  adventure_sequential BOOLEAN,
  raw          JSONB NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (source, source_id, owner_id)
);
CREATE INDEX caches_location_gist ON caches USING GIST (location);
CREATE INDEX caches_owner_idx ON caches (owner_id);
-- Partial index supporting the listCaches default WHERE clause
-- (NOT archived AND NOT disabled). Combines with caches_location_gist
-- in a BitmapAnd for the spatial part. Empty for owners whose caches
-- are all archived/disabled — tiny on the common case.
CREATE INDEX caches_owner_active_idx
  ON caches (owner_id)
  WHERE NOT archived AND NOT disabled;
-- FR-I13: partial index for the "only solved mysteries" filter
-- (WHERE NOT (type='Mystery' AND solved=false)). Solved caches are rare,
-- so the partial index stays tiny.
CREATE INDEX caches_owner_solved_idx
  ON caches (owner_id)
  WHERE solved;
-- "All stages of adventure X" lookup (grouping / completion). Partial — only
-- Adventure Lab rows have a non-NULL adventure_id.
CREATE INDEX caches_adventure_id_idx
  ON caches (adventure_id)
  WHERE adventure_id IS NOT NULL;

CREATE TABLE cache_attributes (
  cache_id BIGINT NOT NULL REFERENCES caches(id) ON DELETE CASCADE,
  attr_id  INT NOT NULL,                                      -- Groundspeak attribute id
  positive BOOLEAN NOT NULL,
  PRIMARY KEY (cache_id, attr_id, positive)
);

CREATE TABLE additional_waypoints (
  id        BIGSERIAL PRIMARY KEY,
  cache_id  BIGINT NOT NULL REFERENCES caches(id) ON DELETE CASCADE,
  type      TEXT NOT NULL,                                    -- 'parking', 'reference', 'stages', ...
  location  GEOGRAPHY(Point, 4326) NOT NULL,
  note      TEXT
);
CREATE INDEX additional_waypoints_location_gist ON additional_waypoints USING GIST (location);

-- ADR-0009 replaced the Overpass-fed osm_landuse with osm2pgsql-fed
-- landuse_polygons. ADR-0011 adds parking_facilities, ADR-0012 adds car_roads,
-- and ADR-0036 adds place_points + the landuse `name` column — all to the same
-- import. The four tables are populated by infra/osm2pgsql/osm-features.lua in a
-- single PBF pass, with freshness recorded in landuse_import_meta.
CREATE TABLE landuse_polygons (
  osm_id    BIGINT NOT NULL,                                  -- OSM way / relation id
  osm_type  CHAR(1) NOT NULL,                                 -- 'W' (way) | 'R' (relation), uppercase from osm2pgsql flex
  kind      TEXT NOT NULL,                                    -- 'forest', 'park', 'residential', ... (see packages/shared/src/landuse)
  name      TEXT,                                             -- ADR-0036: named park/forest → tour "place" anchor; NULL for unnamed
  geom      GEOMETRY(MultiPolygon, 4326) NOT NULL,
  PRIMARY KEY (osm_type, osm_id)
);
CREATE INDEX landuse_polygons_geom_gix ON landuse_polygons USING GIST (geom);
CREATE INDEX landuse_polygons_kind_idx ON landuse_polygons (kind);

CREATE TABLE place_points (                                   -- ADR-0036
  osm_id     BIGINT NOT NULL,                                 -- OSM node id
  place      TEXT NOT NULL,                                   -- city | town | village | hamlet | suburb
  name       TEXT NOT NULL,
  population INTEGER,                                          -- best-effort; breaks ties toward the bigger settlement
  geom       GEOMETRY(Point, 4326) NOT NULL,                  -- settlement centre node
  PRIMARY KEY (osm_id)
);
-- Names a tour by the place most of its route is around (bbox on geom + ST_Distance cap).
CREATE INDEX place_points_geom_gix  ON place_points USING GIST (geom);
CREATE INDEX place_points_place_idx ON place_points (place);

CREATE TABLE parking_facilities (                              -- ADR-0011
  osm_id        BIGINT NOT NULL,
  osm_type      CHAR(1) NOT NULL,                             -- 'N' | 'W' | 'R' (uppercase, osm2pgsql flex)
  geom          GEOMETRY NOT NULL,                            -- Point for nodes, MultiPolygon for ways/relations, 4326
  access        TEXT,                                         -- yes | customers | permit | private | no | …
  fee           TEXT,                                         -- normalised: parking:condition=disc → 'no'
  parking_type  TEXT,                                         -- surface | multi-storey | underground | …
  capacity      INTEGER,
  maxstay       TEXT,
  supervised    TEXT,
  opening_hours TEXT,
  surface       TEXT,
  name          TEXT,
  PRIMARY KEY (osm_type, osm_id)
);
CREATE INDEX parking_facilities_geom_gix    ON parking_facilities USING GIST (geom);
CREATE INDEX parking_facilities_access_idx  ON parking_facilities (access);
CREATE INDEX parking_facilities_fee_idx     ON parking_facilities (fee);

CREATE TABLE car_roads (                                      -- ADR-0012
  osm_id        BIGINT PRIMARY KEY,                           -- ways only (no osm_type)
  geom          GEOMETRY(LineString, 4326) NOT NULL,          -- open ways
  highway       TEXT NOT NULL,                                -- residential | living_street | unclassified | service | tertiary
  access        TEXT,                                         -- fine filter: drop no | private
  motor_vehicle TEXT,                                         -- fine filter: drop no | private
  maxspeed_kmh  INTEGER,                                      -- pre-parsed; fine filter drops ≥ 70 (NULL kept)
  service       TEXT,                                         -- fine filter: drop 'driveway'
  name          TEXT
);
CREATE INDEX car_roads_geom_gix    ON car_roads USING GIST (geom);
CREATE INDEX car_roads_highway_idx ON car_roads (highway);
-- Coarse highway class filter applied in the osm2pgsql Lua; the fine filter
-- (access/motor_vehicle/maxspeed/service) runs at query time in
-- CarRoadsRepository so it's retunable without a re-import. Snapped via
-- ST_ClosestPoint for `osrm-nearest-road` tour-start parking.

CREATE TABLE landuse_import_meta (                             -- single-row, CHECK id=1
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  imported_at   TIMESTAMPTZ NOT NULL,
  pbf_timestamp TIMESTAMPTZ,
  source_file   TEXT,
  replicated_at TIMESTAMPTZ,                                  -- legacy; replication queue dropped per ADR-0010
  replication_state TEXT
);

CREATE TABLE route_legs (
  from_cache_id BIGINT NOT NULL REFERENCES caches(id) ON DELETE CASCADE,
  to_cache_id   BIGINT NOT NULL REFERENCES caches(id) ON DELETE CASCADE,
  profile       TEXT NOT NULL,                                -- 'foot'
  meters        NUMERIC(10,2) NOT NULL,
  seconds       NUMERIC(10,2) NOT NULL,
  geom          GEOGRAPHY(LineString, 4326) NOT NULL,
  fetched_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (from_cache_id, to_cache_id, profile)
);

-- MIGRATED in M6-γ (packages/db/migrations/1779730000000_tours.sql) with the
-- `plan JSONB` column added below holding StoredPlan (PlanResult + cache
-- snapshot), so a saved tour re-renders without re-planning (FR-P1). See
-- design/auth-and-sharing.md §8. The UNIQUE on share_slug provides the
-- slug-lookup index; tours_owner_idx backs the per-user list.
CREATE TABLE tours (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  start_point     GEOGRAPHY(Point, 4326) NOT NULL,
  parking_point   GEOGRAPHY(Point, 4326),
  cache_ids       BIGINT[] NOT NULL,
  total_meters    NUMERIC(10,2) NOT NULL,
  total_seconds   NUMERIC(10,2) NOT NULL,
  geom            GEOGRAPHY(LineString, 4326) NOT NULL,
  score_breakdown JSONB NOT NULL,
  -- Full in-memory PlanResult stored verbatim (legs, dropped caches, parking
  -- choice) + a denormalised cache snapshot for the public shared view, so
  -- GET /shared/:slug never reads owner-scoped cache tables (ADR-0022).
  plan            JSONB NOT NULL,
  share_slug      TEXT UNIQUE,                                -- nullable until shared
  -- Client-captured WebP map snapshot (basemap + route overlay), added in the
  -- M6.5 PWA work (1781000000000_tours-preview-image.sql, FR-W4). Shown
  -- as the My-Tours thumbnail; served owner-scoped via GET /tours/:id/preview.
  -- Of this route only: an update of the route sets both to NULL.
  preview_image   BYTEA,                                      -- nullable until captured/backfilled
  preview_mime    TEXT,                                       -- 'image/webp'
  -- 'adhoc' = made from an imported walk that matched no tour (ADR-0044,
  -- 1790000000000_tours_origin.sql); deleted when the walks consent is withdrawn.
  origin          TEXT NOT NULL DEFAULT 'planned' CHECK (origin IN ('planned', 'adhoc')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()  -- trigger on UPDATE; feeds the freshness check (ADR-0053, 1790100000004)
);
CREATE INDEX tours_owner_idx ON tours (owner_id);

-- Imported walks (FR-A1–FR-A5, ADR-0044, 1790000000001_activities.sql). Stored
-- only with the 'walks' consent; deleted with the tour, the account, or the
-- consent. See design/activities.md.
CREATE TABLE activities (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  tour_id     UUID NOT NULL REFERENCES tours (id) ON DELETE CASCADE,
  started_at  TIMESTAMPTZ NOT NULL,
  ended_at    TIMESTAMPTZ NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('gpx', 'fit', 'device', 'garmin')),
  name        TEXT,
  points      JSONB NOT NULL,                     -- thinned track [[tOffsetS, lng, lat], …]
  geom        GEOGRAPHY (LineString, 4326) NOT NULL,
  stats       JSONB NOT NULL,                     -- ActivityStats incl. statsVersion + visits/outcomes
  external_id TEXT,                               -- Garmin activity id (source 'garmin', FR-A6, 1790100000000)
  has_heart_rate BOOLEAN NOT NULL DEFAULT false,  -- recording carries heart rate (picks between recordings; 1790100000001)
  sport           TEXT NOT NULL DEFAULT 'walking' CHECK (sport IN ('walking','cycling')),  -- walked or cycled (1790100000003)
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),  -- trigger on UPDATE; feeds the freshness check (ADR-0053, 1790100000004)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX activities_owner_started_idx ON activities (owner_id, started_at DESC);
CREATE INDEX activities_tour_idx ON activities (tour_id);  -- per-tour list, walk counts, cascade
-- Synced walks the user deleted, never imported again (FR-A6, 1790100000002).
CREATE TABLE dismissed_walks (
  owner_id     UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  source       TEXT NOT NULL,
  external_id  TEXT NOT NULL,
  dismissed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, source, external_id)
);
-- A pushed Garmin walk is stored once per owner (a repeat push is "ignored").
CREATE UNIQUE INDEX activities_owner_external_idx ON activities (owner_id, source, external_id)
  WHERE external_id IS NOT NULL;

-- No sessions table: M6 stores sessions in Valkey (ADR-0021). Only the
-- stateless-JWT-with-denylist alternative would add a table here.

CREATE TABLE gpx_uploads (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filename       TEXT NOT NULL,
  parsed_count   INT NOT NULL DEFAULT 0,
  status         TEXT NOT NULL,                                 -- 'received', 'parsed', 'failed'
  error          TEXT,
  uploaded_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Raw GPX bytes preservation (migration 1779650000000). NULL when
  -- no raw file is stored: rows predating the feature, files that
  -- couldn't be read, and the oldest above 500 MB per account (FR-I9;
  -- those keep raw_sha256). When set, the gzipped XML lives at
  -- `{UPLOADS_DIR}/{id}.gpx.gz` — see docker volume `gctp-uploads`.
  -- raw_sha256 (SHA-256 of the *uncompressed* XML) also backs the
  -- FR-I12 upload dedup: a re-upload whose hash matches this owner's
  -- newest status='parsed' row is skipped (no re-store/re-parse). No
  -- dedicated index — gpx_uploads stays tiny (< 1k rows lifetime).
  raw_size_bytes BIGINT,
  raw_sha256     TEXT,
  -- FR-I10: top-level <gpx><time> of the PQ (when Groundspeak
  -- generated it). NULL if absent. Copied onto each upserted cache's
  -- source_exported_at so the staleness guard can compare.
  exported_at    TIMESTAMPTZ
);

-- FR-SF8 (migration 1779670000000): description_hints stores the keys
-- returned by `scanDescriptionHints` over the cache's short+long
-- description text. THREE-state nullability is intentional:
--   NULL      = never scanned (pre-PR3 row; back-fill via
--               POST /admin/uploads/:id/reprocess)
--   '{}'      = scanned, no hints matched
--   non-empty = scanned, hints found (e.g. {'fishingRod','binoculars'})
-- No index — column is SELECT-projected only; filtering happens
-- client-side after fetch.
ALTER TABLE caches ADD COLUMN description_hints TEXT[];

-- Migration 1790600000000: the cache's hint as the export has it
-- (<groundspeak:encoded_hints>, plain text). NULL = none, or never imported
-- with one; a file without the element leaves it, an empty one clears it.
-- Read by id only (device cache file, FR-D2.6): no index.
ALTER TABLE caches ADD COLUMN hint TEXT;

-- FR-I13 (migration 1779710000000): solved / corrected coordinates.
-- Invariant: `location` is the coordinate the planner uses and is
-- AUTHORITATIVE once solved — a non-solved upload (a routine PQ) writes
-- only `published_location` + metadata and NEVER overwrites a solved
-- `location`; a solved upload (solvedCoordinates=true) writes `location` +
-- solved + solved_at and NEVER overwrites `published_location`. The two
-- modes touch disjoint coordinate columns, so they can't clobber each other
-- and solved uploads bypass the FR-I10 staleness guard. Because changing the
-- solved coordinate MOVES the cache, the upsert (and the
-- DELETE /caches/:id/solved-coordinates revert) invalidate that cache's
-- route_legs + cache_landuse in the same transaction so the walking-precompute
-- re-warm recomputes them (the precompute's freshness filter would otherwise
-- skip the stale legs).
ALTER TABLE caches
  ADD COLUMN published_location GEOGRAPHY(Point, 4326),
  ADD COLUMN solved             BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN solved_at          TIMESTAMPTZ;
UPDATE caches SET published_location = location;  -- back-fill: today location == posted

-- FR-SF1: stage_count is NOT a column — it's computed via a sibling
-- subquery in caches.repository.ts:
--   (SELECT COUNT(*)::int FROM additional_waypoints w
--    WHERE w.cache_id = c.id AND w.type = 'stages') AS stage_count
-- Uses the existing additional_waypoints_cache_idx; no new index.

CREATE TABLE landuse_profiles (                                -- M5-β
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    UUID REFERENCES users(id) ON DELETE CASCADE,    -- NULL = system profile
  name        TEXT NOT NULL,
  description TEXT,
  -- Canonical kinds the profile rewards. Must be a subset of
  -- packages/shared/src/landuse LANDUSE_KINDS (validated app-side).
  -- Per-kind weights are deferred; today every kind in the set
  -- counts equally toward the cluster's `landuseMatch` term.
  kinds       JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX landuse_profiles_owner_idx ON landuse_profiles (owner_id);
-- Three seed system profiles ship with the migration:
--   Forest-heavy (forest, park, scrub, heath)
--   Urban        (residential, industrial)
--   Balanced     (forest, park, meadow, heath, scrub, residential, farmland)

CREATE TABLE route_profiles (                                  -- FR-T19, ADR-0039
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    UUID REFERENCES users(id) ON DELETE CASCADE,    -- NULL = system preset (read-only)
  name        TEXT NOT NULL,
  description TEXT,
  -- Versioned zod RouteProfileSettings (packages/shared/src/route-profiles),
  -- validated app-side; every field defaulted, so rows may be sparse.
  settings    JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Unique name per owner (case-insensitive); also serves the per-owner list.
CREATE UNIQUE INDEX route_profiles_owner_name_uq
  ON route_profiles (COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));
-- Seeded presets: Quick traditionals, Forest walk, Adventure Lab day.
-- (Supersedes the never-built `preference_profiles` sketch.)

CREATE TABLE cache_finds (
  cache_id  BIGINT NOT NULL REFERENCES caches(id) ON DELETE CASCADE,
  user_id   UUID   NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
  found_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  source    TEXT   NOT NULL,        -- 'manual' | 'gpx-finds-import' | 'gc-com'
  PRIMARY KEY (cache_id, user_id)
);
CREATE INDEX cache_finds_user_idx ON cache_finds (user_id);
```

A separate table (not a `found` column on `caches`) so that public-source rows in M7+ — where `owner_id IS NULL` — can still carry per-user finds without ambiguity.

### Privacy: policy version seen, consents (FR-P13, FR-P14)

```sql
ALTER TABLE users ADD COLUMN privacy_version_seen TEXT;      -- 1789000000000; set at sign-up, NULL/older → notice

CREATE TABLE user_consents (                                 -- 1789000000001
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose         TEXT NOT NULL,                -- 'walks' (ADR-0044)
  policy_version  TEXT NOT NULL,                -- PRIVACY_VERSION at the grant
  granted_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  withdrawn_at    TIMESTAMPTZ                   -- set on withdraw; a new grant is a new row
);
CREATE UNIQUE INDEX user_consents_active_uq ON user_consents (user_id, purpose) WHERE withdrawn_at IS NULL;

CREATE TABLE account_deletions (                             -- 1789000000002
  user_id     UUID PRIMARY KEY,                 -- no FK: the user is gone
  deleted_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);  -- id-only journal: pruned after PRIVACY_BACKUP_RETENTION_DAYS; re-applied after a restore

CREATE TABLE adventure_lab_sync_areas (                      -- 1789000000003
  id         BIGSERIAL PRIMARY KEY,
  owner_id   UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  area       GEOMETRY (Polygon, 4326) NOT NULL,   -- a circle the area sync fetched completely
  synced_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);  -- FR-I22 coverage; GIST (area) + (owner_id, synced_at); pruned after 60 days on write
```

Every table with a foreign key to `users` cascades on delete; `apps/api/src/privacy/personal-data.ts` lists them for the data export, and an integration test keeps that list equal to the schema's foreign keys.

### Device tokens and pairings (FR-D1)

Garmin companion pairing ([design/devices.md](devices.md), ADR-0043). Hashes only — neither the bearer token nor the device code is ever stored.

```sql
CREATE TABLE device_tokens (                                   -- 1788000000000
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,                  -- user-chosen ("Fenix 8")
  token_hash    TEXT NOT NULL UNIQUE,           -- SHA-256 hex of the bearer; guard lookup
  scopes        TEXT[] NOT NULL,                -- {device:tours:read, device:walks:sync}
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at  TIMESTAMPTZ,                    -- stamped at most once a minute
  revoked_at    TIMESTAMPTZ                     -- set on revoke; row kept
);
CREATE INDEX device_tokens_user_active_idx ON device_tokens (user_id) WHERE revoked_at IS NULL;

CREATE TABLE device_pairings (                                 -- 1788000000001
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_code_hash  TEXT NOT NULL UNIQUE,       -- SHA-256 of the device's poll secret
  user_code         TEXT NOT NULL UNIQUE,       -- XXXX-XXXX shown on the device
  device_model      TEXT,
  expires_at        TIMESTAMPTZ NOT NULL,       -- created + 10 min
  approved_by       UUID REFERENCES users(id) ON DELETE CASCADE,
  device_name       TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX device_pairings_expires_idx ON device_pairings (expires_at);
```

A pairing row lives until the device collects its token (deleted in the same transaction that inserts the token) or expires (deleted when the next pairing starts).

### Coverage and region requests (FR-R1–R4)

Region coverage and anonymous region requests ([design/coverage.md](coverage.md), ADR-0054). `region_requests` has no FK to `users`; it is personal data matched by email (see [privacy.md](privacy.md#3-download-my-data)).

```sql
CREATE TABLE coverage_areas (                                  -- 1790200000000
  region     TEXT PRIMARY KEY,                    -- Geofabrik path, "europe/netherlands"
  name       TEXT NOT NULL,                       -- display name (Geofabrik index)
  geom       GEOGRAPHY(MultiPolygon, 4326) NOT NULL,
  loaded_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX coverage_areas_geom_gix ON coverage_areas USING GIST (geom);

CREATE TABLE region_requests (                                 -- 1790200000001
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email               CITEXT NOT NULL,
  center              GEOGRAPHY(Point, 4326) NOT NULL,
  radius_m            INTEGER NOT NULL CHECK (radius_m BETWEEN 5000 AND 50000),
  withdraw_hash       TEXT NOT NULL UNIQUE,       -- SHA-256 of the withdraw token
  consent_version     TEXT NOT NULL,              -- PRIVACY_VERSION at the request
  covered_at_request  REAL NOT NULL DEFAULT 0,    -- share of the circle covered then
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- GiST on center; btree on email (cap + dedupe) and created_at (24-month purge)
```

`coverage_areas` is replaced from the outline files at api boot and daily; `region_requests` rows go after the operator's one email, after 24 months, by withdraw link, or with the account of the same email.

## Spatial helpers

- Radius search: `ST_DWithin(location, ST_MakePoint(:lng, :lat)::geography, :meters)` — uses the GIST index.
- Landuse context: `ST_Contains(landuse.polygon::geometry, caches.location::geometry)`.
- Tour polyline: assembled from `route_legs.geom` concatenated in visit order.
- Exclude-found filter: `NOT EXISTS (SELECT 1 FROM cache_finds f WHERE f.cache_id = c.id AND f.user_id = :userId)` — also used as a `foundByMe` boolean in the projection so the UI can dim still-shown found markers.

## Row-level access

User-uploaded GPX caches have `owner_id` set. Source-adapter rows (OKAPI / GC.com) have `owner_id = NULL` and are world-readable. Repository methods take an explicit `userId` and union `(owner_id = :userId OR owner_id IS NULL)`. No Postgres RLS — enforced in the data layer because it's read-heavy and an `owner_id IS NULL` shortcut is faster than a row-by-row policy check. The `cache_finds` table follows the same pattern: every find query filters by `user_id` in the data layer.
