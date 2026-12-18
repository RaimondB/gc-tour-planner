-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Walked activities (FR-A1–FR-A5, ADR-0044): an imported walk — its thinned
-- track and the statistics computed from it — linked to the saved tour it
-- walked. Personal location data, stored only with the "walks" consent
-- (ADR-0045): listed in personal-data.ts, deleted with the account (cascade),
-- with its tour (cascade), and when the consent is withdrawn.
--
--   points  JSONB  [[tOffsetS, lng, lat], …] — the thinned track, seconds from
--                  started_at. Drawn on the map and re-read when stats change.
--   geom    the same track as a LineString, for the map and overlap queries.
--   stats   JSONB  totals, moving speed, stops and per-cache visits with the
--                  user's outcome; carries `statsVersion` so a later engine can
--                  recompute old walks.
--
-- Indexes: (owner_id, started_at DESC) backs a tour's / the user's walk list,
-- newest first; (tour_id) backs the per-tour list, the walk counts on the
-- tours list, and the cascade from tours. No GIST on geom: matching a walk to
-- a tour reads the owner's tours (tours_owner_idx), never other walks.

-- Up Migration

CREATE TABLE activities (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  tour_id     UUID NOT NULL REFERENCES tours (id) ON DELETE CASCADE,
  started_at  TIMESTAMPTZ NOT NULL,
  ended_at    TIMESTAMPTZ NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('gpx', 'fit', 'device')),
  name        TEXT,
  points      JSONB NOT NULL,
  geom        GEOGRAPHY (LineString, 4326) NOT NULL,
  stats       JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX activities_owner_started_idx ON activities (owner_id, started_at DESC);
CREATE INDEX activities_tour_idx ON activities (tour_id);

-- Down Migration

DROP TABLE IF EXISTS activities;
