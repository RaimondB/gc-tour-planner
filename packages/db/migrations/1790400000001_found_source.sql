-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Which finds count as "found" for a user (ADR-0057): 'gctp' (default) = every
-- find, including caches marked found in GCTP; 'official' = only geocaching.com
-- finds from a My Finds import ('gpx-finds-import') and Adventure Lab
-- completion from the Lab2Gpx sync ('adventure-lab').
--
-- effective_finds applies the choice, so every reader that asks "is this cache
-- found?" reads the view instead of cache_finds and gets one meaning across the
-- app. It's a simple join the planner inlines: cache_finds' primary key
-- (cache_id, user_id) and cache_finds_user_idx still serve the lookups, and the
-- users row comes by primary key.

-- Up Migration

ALTER TABLE users
  ADD COLUMN found_source TEXT NOT NULL DEFAULT 'gctp'
  CHECK (found_source IN ('gctp', 'official'));

COMMENT ON COLUMN users.found_source IS
  'Which finds count as found: gctp = all (incl. marked in GCTP), official = geocaching.com finds + Adventure Lab completion only (ADR-0057).';

CREATE VIEW effective_finds AS
  SELECT f.cache_id, f.user_id, f.found_at, f.source
  FROM cache_finds f
  JOIN users u ON u.id = f.user_id
  WHERE u.found_source = 'gctp' OR f.source <> 'manual';


-- Down Migration

DROP VIEW effective_finds;
ALTER TABLE users DROP COLUMN found_source;
