-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Adventure Lab sync coverage (FR-I22, ADR-0049). Each row is one circle a
-- user's area sync fetched completely from Lab2Gpx (the request returned fewer
-- adventures than its limit), and when. `GET /adventure-labs/coverage` unions
-- the owner's circles synced within the freshness window and returns the share
-- of an area they cover.
--
-- Personal data (where a user plans): listed in personal-data.ts, deleted with
-- the account (cascade), pruned after 60 days.
--
-- Indexes: GIST on `area` for the coverage intersection (ST_Intersects with the
-- queried circle); (owner_id, synced_at) for the per-owner window + the prune.

-- Up Migration

CREATE TABLE adventure_lab_sync_areas (
  id         BIGSERIAL PRIMARY KEY,
  owner_id   UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  area       GEOMETRY (Polygon, 4326) NOT NULL,
  synced_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX adventure_lab_sync_areas_area_gix
  ON adventure_lab_sync_areas USING GIST (area);
CREATE INDEX adventure_lab_sync_areas_owner_synced_idx
  ON adventure_lab_sync_areas (owner_id, synced_at);

-- Down Migration

DROP TABLE IF EXISTS adventure_lab_sync_areas;
