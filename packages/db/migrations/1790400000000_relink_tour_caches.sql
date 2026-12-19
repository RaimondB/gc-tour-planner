-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Saved tours keep their caches when a cache row is replaced (ADR-0056).
--
-- The FR-I17 dedup (migration 1784 and CachesRepository.dedupAdventureStages)
-- deletes the hyphenated twin of an Adventure Lab stage ("LC13WG-1") and keeps
-- the row in Lab2Gpx's current scheme ("LC13WG1"). Tours, walks and finds that
-- referenced the deleted row were left pointing at an id that no longer
-- resolves, so the tour showed the stage as missing although it still exists.
--
-- relink_cache_refs(owner, old, new) moves every reference from one cache row
-- of an owner to another: tours.cache_ids and the ids inside tours.plan
-- (orderedCacheIds, droppedCacheIds, droppedCaches[].id, legs[].from/toCacheId,
-- caches[] — whose snapshot also takes the new row's code, name and type),
-- activities.stats.visits[].cacheId, and cache_finds. A tour that already holds
-- the new id is left alone (it would hold the stage twice). The dedup calls it
-- before deleting.
--
-- relink_orphaned_tour_caches(owner) repairs tours orphaned before that: each
-- snapshot cache whose row is gone is matched to the owner's single cache with
-- the same code once a "-<digits>" stage separator is dropped. NULL owner = all.
--
-- Indexes: tours_owner_idx and activities_owner_started_idx (owner_id) scope the
-- updates; the code match is a one-off over the owner's caches.

-- Up Migration

CREATE FUNCTION remap_json_ids(arr jsonb, p_old bigint, p_new bigint)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN arr IS NULL OR jsonb_typeof(arr) <> 'array' THEN arr ELSE
    COALESCE((
      SELECT jsonb_agg(CASE WHEN e = to_jsonb(p_old) THEN to_jsonb(p_new) ELSE e END ORDER BY i)
      FROM jsonb_array_elements(arr) WITH ORDINALITY AS x(e, i)
    ), '[]'::jsonb)
  END
$$;

-- In an array of objects, set `key` to p_new where it equals p_old; `extra`
-- is merged into those objects too.
CREATE FUNCTION remap_json_obj_ids(arr jsonb, key text, p_old bigint, p_new bigint, extra jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN arr IS NULL OR jsonb_typeof(arr) <> 'array' THEN arr ELSE
    COALESCE((
      SELECT jsonb_agg(
        CASE WHEN e -> key = to_jsonb(p_old)
          THEN jsonb_set(e, ARRAY[key], to_jsonb(p_new)) || extra
          ELSE e END
        ORDER BY i)
      FROM jsonb_array_elements(arr) WITH ORDINALITY AS x(e, i)
    ), '[]'::jsonb)
  END
$$;

CREATE FUNCTION relink_cache_refs(p_owner uuid, p_old bigint, p_new bigint)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  snap jsonb;
  n integer;
BEGIN
  SELECT jsonb_build_object('code', code, 'name', name, 'type', type)
    INTO snap FROM caches WHERE id = p_new AND owner_id = p_owner;
  IF snap IS NULL OR p_old = p_new THEN
    RETURN 0;
  END IF;

  UPDATE tours t SET
    cache_ids = array_replace(t.cache_ids, p_old, p_new),
    plan = t.plan
      || jsonb_build_object(
           'orderedCacheIds', remap_json_ids(t.plan -> 'orderedCacheIds', p_old, p_new),
           'caches', remap_json_obj_ids(t.plan -> 'caches', 'id', p_old, p_new, snap),
           'legs', remap_json_obj_ids(
                     remap_json_obj_ids(t.plan -> 'legs', 'fromCacheId', p_old, p_new),
                     'toCacheId', p_old, p_new))
      || CASE WHEN t.plan ? 'droppedCacheIds'
           THEN jsonb_build_object('droppedCacheIds', remap_json_ids(t.plan -> 'droppedCacheIds', p_old, p_new))
           ELSE '{}'::jsonb END
      || CASE WHEN t.plan ? 'droppedCaches'
           THEN jsonb_build_object('droppedCaches', remap_json_obj_ids(t.plan -> 'droppedCaches', 'id', p_old, p_new))
           ELSE '{}'::jsonb END
  WHERE t.owner_id = p_owner
    AND (p_old = ANY (t.cache_ids)
         OR t.plan -> 'orderedCacheIds' @> to_jsonb(ARRAY[p_old])
         OR t.plan -> 'droppedCacheIds' @> to_jsonb(ARRAY[p_old]))
    AND NOT (p_new = ANY (t.cache_ids))
    AND NOT COALESCE(t.plan -> 'orderedCacheIds' @> to_jsonb(ARRAY[p_new]), false);
  GET DIAGNOSTICS n = ROW_COUNT;

  UPDATE activities a SET
    stats = jsonb_set(a.stats, '{visits}',
      remap_json_obj_ids(a.stats -> 'visits', 'cacheId', p_old, p_new))
  WHERE a.owner_id = p_owner
    AND a.stats -> 'visits' @> jsonb_build_array(jsonb_build_object('cacheId', p_old));

  INSERT INTO cache_finds (cache_id, user_id, found_at, source)
    SELECT p_new, f.user_id, f.found_at, f.source
    FROM cache_finds f WHERE f.cache_id = p_old
  ON CONFLICT DO NOTHING;
  DELETE FROM cache_finds WHERE cache_id = p_old;

  RETURN n;
END
$$;

CREATE FUNCTION relink_orphaned_tour_caches(p_owner uuid)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  r record;
  total integer := 0;
BEGIN
  FOR r IN
    WITH orphan AS (
      SELECT DISTINCT t.owner_id, (s ->> 'id')::bigint AS old_id, s ->> 'code' AS code
      FROM tours t, jsonb_array_elements(t.plan -> 'caches') s
      WHERE (p_owner IS NULL OR t.owner_id = p_owner)
        AND NOT EXISTS (SELECT 1 FROM caches c WHERE c.id = (s ->> 'id')::bigint)
    )
    SELECT o.owner_id, o.old_id, min(c.id) AS new_id
    FROM orphan o
    JOIN caches c
      ON c.owner_id = o.owner_id
     AND regexp_replace(c.code, '-([0-9]+)$', '\1')
       = regexp_replace(o.code, '-([0-9]+)$', '\1')
    GROUP BY o.owner_id, o.old_id
    HAVING count(*) = 1
  LOOP
    total := total + relink_cache_refs(r.owner_id, r.old_id, r.new_id);
  END LOOP;
  RETURN total;
END
$$;

SELECT relink_orphaned_tour_caches(NULL);


-- Down Migration

-- The repaired references stay repaired (the old ids no longer exist).
DROP FUNCTION relink_orphaned_tour_caches(uuid);
DROP FUNCTION relink_cache_refs(uuid, bigint, bigint);
DROP FUNCTION remap_json_obj_ids(jsonb, text, bigint, bigint, jsonb);
DROP FUNCTION remap_json_ids(jsonb, bigint, bigint);
