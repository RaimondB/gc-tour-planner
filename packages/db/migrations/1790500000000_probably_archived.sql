-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Caches that are probably archived (ADR-0058). A pocket query leaves archived
-- caches out, so the only trace is silence: the cache's data date stops moving
-- while newer imports refresh the caches around it.
--
-- Rule: an unfound cache (not an Adventure Lab stage, not archived) is probably
-- archived when, among the owner's unfound non-Lab, non-archived caches within
-- 1 km, at least 5 exist and at least 90 % have a data date
-- (COALESCE(source_exported_at, last_seen_at)) at least 7 days newer.
-- "Unfound" follows the user's found-source choice (effective_finds, ADR-0057);
-- found caches are refreshed by My Finds, which says nothing about which areas
-- a pocket query covered.
--
-- judge_probably_archived(owner, area, delete) re-judges the owner's caches
-- whose location lies within 1 km of `area` (all of them when NULL): marks the
-- ones the rule holds for, clears the mark where it no longer holds, and with
-- `delete` removes marked caches nothing of the user's depends on (no saved
-- tour holds it, no walk visited it, no solved coordinates, no find). Those
-- stay, marked and hidden. Deleting cascades the cache's attributes,
-- waypoints, walking legs, precompute state and landuse rows. An import that
-- refreshes a cache clears its mark (gpx.repository), and one that has a
-- deleted cache again inserts it anew.
--
-- Spatial work uses caches_location_gist (ST_DWithin on geography); the
-- owner filter and the partial index below keep the mark scans small.

ALTER TABLE caches ADD COLUMN probably_archived_at timestamptz;

CREATE INDEX caches_probably_archived_idx ON caches (owner_id)
  WHERE probably_archived_at IS NOT NULL;

CREATE FUNCTION judge_probably_archived(
  p_owner uuid,
  p_area geography,
  p_delete boolean
) RETURNS TABLE (marked int, cleared int, deleted int)
LANGUAGE plpgsql AS $$
DECLARE
  v_stale bigint[];
  v_marked int := 0;
  v_cleared int := 0;
  v_deleted int := 0;
BEGIN
  WITH judged AS (
    SELECT c.id, c.location,
           COALESCE(c.source_exported_at, c.last_seen_at) AS d
      FROM caches c
     WHERE c.owner_id = p_owner
       AND c.type <> 'Adventure Lab'
       AND NOT c.archived
       AND (p_area IS NULL OR ST_DWithin(c.location, p_area, 1000))
       AND NOT EXISTS (SELECT 1 FROM effective_finds f
                        WHERE f.cache_id = c.id AND f.user_id = p_owner)
  )
  SELECT COALESCE(array_agg(j.id), '{}') INTO v_stale
    FROM judged j
    CROSS JOIN LATERAL (
      SELECT count(*) AS nb,
             count(*) FILTER (
               WHERE COALESCE(o.source_exported_at, o.last_seen_at)
                     > j.d + interval '7 days') AS newer
        FROM caches o
       WHERE o.owner_id = p_owner
         AND o.id <> j.id
         AND o.type <> 'Adventure Lab'
         AND NOT o.archived
         AND ST_DWithin(o.location, j.location, 1000)
         AND NOT EXISTS (SELECT 1 FROM effective_finds f
                          WHERE f.cache_id = o.id AND f.user_id = p_owner)
    ) n
   WHERE n.nb >= 5 AND n.newer >= 0.9 * n.nb;

  UPDATE caches SET probably_archived_at = now()
   WHERE id = ANY (v_stale) AND probably_archived_at IS NULL;
  GET DIAGNOSTICS v_marked = ROW_COUNT;

  UPDATE caches c SET probably_archived_at = NULL
   WHERE c.owner_id = p_owner
     AND c.probably_archived_at IS NOT NULL
     AND (p_area IS NULL OR ST_DWithin(c.location, p_area, 1000))
     AND NOT (c.id = ANY (v_stale));
  GET DIAGNOSTICS v_cleared = ROW_COUNT;

  IF p_delete THEN
    DELETE FROM caches c
     WHERE c.id = ANY (v_stale)
       AND NOT c.solved
       AND NOT EXISTS (SELECT 1 FROM tours t
                        WHERE t.owner_id = p_owner AND c.id = ANY (t.cache_ids))
       AND NOT EXISTS (SELECT 1 FROM activities a,
                              jsonb_array_elements(COALESCE(a.stats->'visits', '[]')) v
                        WHERE a.owner_id = p_owner
                          AND (v->>'cacheId')::bigint = c.id)
       AND NOT EXISTS (SELECT 1 FROM cache_finds f WHERE f.cache_id = c.id);
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
  END IF;

  RETURN QUERY SELECT v_marked, v_cleared, v_deleted;
END;
$$;

-- Mark (never delete) once for everyone; deleting waits for the next import
-- of each area.
SELECT judge_probably_archived(u.id, NULL, false) FROM users u;
