-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Walks imported from Garmin Connect (FR-A6, ADR-0052): source 'garmin', and
-- Garmin's activity id in `external_id` so one Garmin walk is never stored
-- twice for a user. The partial unique index backs that check; uploaded
-- walks have no external id.

-- Up Migration

ALTER TABLE activities DROP CONSTRAINT activities_source_check;
ALTER TABLE activities ADD CONSTRAINT activities_source_check
  CHECK (source IN ('gpx', 'fit', 'device', 'garmin'));
ALTER TABLE activities ADD COLUMN external_id TEXT;
CREATE UNIQUE INDEX activities_owner_external_idx
  ON activities (owner_id, source, external_id)
  WHERE external_id IS NOT NULL;

-- Down Migration

DROP INDEX IF EXISTS activities_owner_external_idx;
ALTER TABLE activities DROP COLUMN IF EXISTS external_id;
DELETE FROM activities WHERE source = 'garmin';
ALTER TABLE activities DROP CONSTRAINT activities_source_check;
ALTER TABLE activities ADD CONSTRAINT activities_source_check
  CHECK (source IN ('gpx', 'fit', 'device'));
