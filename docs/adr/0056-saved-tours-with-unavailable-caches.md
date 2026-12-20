# ADR-0056 — Saved tours with archived, gone or disabled caches

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** Raimond Brookman (owner)
- **Requirements:** [FR-P2.5](../requirements/persistence-sharing.md), [FR-M16](../requirements/map-ui.md)
- **Related:** [ADR-0047](0047-saved-tours-recognizable-on-the-map.md) (saved tours on the map), [ADR-0044](0044-walked-activities-and-learned-statistics.md) (walks), [FR-I17](../requirements/ingest.md) (Adventure Lab stage dedup), [ADR-0053](0053-freshness-check-for-tour-and-walk-reads.md) (freshness)

## Context

A saved tour stores its cache ids plus a snapshot of each cache (code, name,
type, location), so it still draws when a cache row changes (FR-P1.3). The
owner noticed tours whose caches "are no longer in the account": the popup
showed the type as *Other*, *D … / T …* and *Loading details…* for ever.

Looking at the data, three things were going on:

1. **The same cache under a new id.** Adventure Lab stages first imported in
   Lab2Gpx's old code scheme (`LC13WG-1`) were re-imported in the current one
   (`LC13WG1`), and the FR-I17 dedup deleted the old rows. The tours, walks and
   finds that referenced them were left pointing at ids that no longer exist —
   though the stage itself was still there. That is a bug, not a gone cache.
2. **Archived caches.** A newer pocket query marks a cache archived. Its row
   stays (hidden from the map), and a tour holding it routes to a cache that
   can't be found any more.
3. **Disabled caches.** Temporarily unavailable; they often come back.

## Decision

1. **References follow a replaced row.** A database function
   `relink_cache_refs(owner, old, new)` moves every reference from one cache
   row to another: `tours.cache_ids`, every id in `tours.plan`
   (`orderedCacheIds`, `droppedCacheIds`, `droppedCaches`, `legs`, and the
   `caches` snapshot, which also takes the new row's code, name and type),
   walk visits (`activities.stats.visits[].cacheId`) and `cache_finds`. The
   dedup calls it before deleting. `relink_orphaned_tour_caches(owner)` repairs
   tours orphaned earlier: a snapshot cache whose row is gone is matched to the
   owner's single cache with the same code once a `-<digits>` stage separator
   is dropped; the migration runs it once for everyone. One implementation in
   SQL, so the migration and the dedup can't drift apart.
2. **Every tour read says which caches are unavailable.** `GET /tours`,
   `GET /tours/:id` and `GET /tours/footprints` carry `unavailableCaches`:
   `[{ id, status }]` in tour order, `status` = `archived`, `missing` (no row
   any more) or `disabled`; empty when all are fine. Computed on read against
   the owner's caches by primary key — no stored flag that could go stale.
3. **"Needs update" = not walked + archived or missing caches.** Such a tour
   should be updated or deleted. A **walked** tour is kept as it was walked
   and only says what changed since. **Disabled** caches get a soft note, no
   prompt.
4. **Where it shows.**
   - *My Tours*: an amber chip (*2 caches archived, 1 gone*) on a tour that
     needs an update, a grey one on a walked tour, a grey *1 cache temporarily
     disabled*; a *Needs update (N)* filter (`/tours?update=1`) when N > 0.
   - *Opened tour*: a notice above the plan. For a tour that needs an update it
     offers **Replan without them** and **Delete tour**.
   - *Map*: the opened tour's archived / gone stops are grey with a red ring;
     their popup says *Archived by its owner* or *No longer in your cache
     data* (no details to load, no *Mark as found*), a disabled one *Temporarily
     disabled*. A popup whose detail read 404s says *gone* too. A saved tour's
     pin gets an amber dot when the tour needs an update.
5. **Updating is replanning.** Replanning an opened tour leaves its archived
   and gone caches out; *Save changes* then overwrites the tour (FR-P2.4). No
   automatic rewrite of stored tours. A *skipped* cache (`droppedCacheIds`)
   the user no longer has is left out of the plan as read (`GET /tours/:id`):
   Replan sends the skipped caches back to the planner, which would reject an
   unknown id. (Plans saved before drops carried codes could not be repointed
   by code.)
6. **Freshness** (ADR-0053) also counts the user's caches, so a deleted row
   changes the ETag; imports already bump it through the data date.

## Consequences

- The FR-I17 dedup no longer orphans saved tours, walks or finds, and the one
  UAT tour it had orphaned is repaired by the migration (15 stages).
- Each tour read joins its cache ids against `caches` by primary key — a few
  index lookups per tour, cheap next to the walk subqueries already there.
- The replan can still pull an archived cache back in through the old plan's
  dropped caches (those aren't checked); the planner drops it again if it
  doesn't fit, and the notice shows if it ends up in the saved tour.
- A tour where every cache is gone can't be replanned (fewer than two caches);
  the notice still offers *Delete tour*.

## Alternatives considered

- **Flag the "same cache, new id" tours too.** Rejected: the cache still
  exists; asking the user to repair our own bookkeeping is wrong.
- **Store a needs-update flag on the tour.** Rejected: it would have to be
  maintained by every import and dedup; computing on read is always right.
- **Rewrite stored tours automatically without the dead caches.** Rejected by
  the owner: the result needs a look (the loop changes), so the user replans
  and saves.
- **Flag disabled caches like archived ones.** Rejected by the owner: they're
  usually back within weeks.
