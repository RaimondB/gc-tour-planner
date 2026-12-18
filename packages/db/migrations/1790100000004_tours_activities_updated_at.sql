-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- When a tour or walk last changed (ADR-0053): the user's data version — the
-- freshness check behind the ETag of the tour and walk reads — is built from
-- count + max(updated_at) per table, so a rename, re-plan, share, outcome edit
-- or move must move it too. A trigger keeps it current for every UPDATE,
-- whichever code path writes. Read as max(updated_at) WHERE owner_id = $1,
-- through the owner indexes (tours_owner_idx,
-- activities_owner_started_idx): a user's rows only, no index of its own.

-- Up Migration

ALTER TABLE tours ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
UPDATE tours SET updated_at = created_at;
ALTER TABLE activities ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
UPDATE activities SET updated_at = created_at;

CREATE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- clock_timestamp(), not now(): a long transaction committing late must
  -- still move max(updated_at) past changes committed meanwhile.
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

CREATE TRIGGER tours_touch_updated_at BEFORE UPDATE ON tours
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER activities_touch_updated_at BEFORE UPDATE ON activities
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Down Migration

DROP TRIGGER activities_touch_updated_at ON activities;
DROP TRIGGER tours_touch_updated_at ON tours;
DROP FUNCTION touch_updated_at();
ALTER TABLE activities DROP COLUMN updated_at;
ALTER TABLE tours DROP COLUMN updated_at;
