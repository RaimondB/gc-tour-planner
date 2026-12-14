-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Synced walks the user deleted (FR-A6, ADR-0052): deleting a walk from
-- Garmin Connect, or the tour holding it, keeps its source + external id here
-- so the sync never imports it again. Personal data under the walks consent:
-- exported, purged with the consent, deleted with the account. The primary
-- key serves the per-walk lookup on import.

-- Up Migration

CREATE TABLE dismissed_walks (
  owner_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  dismissed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, source, external_id)
);

-- Down Migration

DROP TABLE dismissed_walks;
