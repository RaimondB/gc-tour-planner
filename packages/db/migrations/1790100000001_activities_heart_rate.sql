-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Whether a walk's recording carries heart rate (FR-A6, ADR-0052). Not the
-- values: only the flag, which tells a watch's recording (worn, with heart
-- rate) from a handheld's when two devices recorded the same outing. Looked
-- up by id through activities_owner_started_idx; no index of its own.

-- Up Migration

ALTER TABLE activities ADD COLUMN has_heart_rate BOOLEAN NOT NULL DEFAULT false;

-- Down Migration

ALTER TABLE activities DROP COLUMN has_heart_rate;
