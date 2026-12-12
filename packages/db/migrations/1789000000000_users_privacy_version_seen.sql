-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Which privacy-policy version the user has been shown (FR-P13, ADR-0045).
-- New accounts get the current version at creation; NULL (every existing
-- account) or an older version → the app shows a one-time "policy updated"
-- notice and records the version once the user acknowledges it.
-- No index: only read and written by user id.

-- Up Migration

ALTER TABLE users ADD COLUMN privacy_version_seen TEXT;

-- Down Migration

ALTER TABLE users DROP COLUMN IF EXISTS privacy_version_seen;
