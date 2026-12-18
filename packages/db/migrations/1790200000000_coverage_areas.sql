-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- The regions this deployment covers (FR-R1, ADR-0054): one row per
-- configured OSM extract, its outline as Geofabrik publishes it (a `.poly`
-- next to the extract). Not user data: the api replaces the rows at boot from
-- the outlines osm-prep downloaded. The GiST index serves the "is this circle
-- already covered" check of a region request (ST_Covers).

-- Up Migration

CREATE TABLE coverage_areas (
  region     TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  geom       GEOGRAPHY(MultiPolygon, 4326) NOT NULL,
  loaded_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX coverage_areas_geom_gix ON coverage_areas USING GIST (geom);

-- Down Migration

DROP TABLE coverage_areas;
