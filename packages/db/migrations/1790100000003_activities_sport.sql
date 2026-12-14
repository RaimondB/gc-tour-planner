-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Whether a recording was walked or cycled (FR-A6, ADR-0052). Geocaching
-- rounds by bike are imported too; the sport keeps them out of the walking
-- speed the profile suggestions learn (FR-A4). Read with the walk's row; no
-- index of its own.

-- Up Migration

ALTER TABLE activities ADD COLUMN sport TEXT NOT NULL DEFAULT 'walking'
  CHECK (sport IN ('walking', 'cycling'));

-- Down Migration

ALTER TABLE activities DROP COLUMN sport;
