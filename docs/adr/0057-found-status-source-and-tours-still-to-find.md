# ADR-0057 — Which finds count as found; tours' caches still to find

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** Raimond Brookman (owner)
- **Requirements:** [FR-I23](../requirements/ingest.md), [FR-P2.6](../requirements/persistence-sharing.md), [FR-M16](../requirements/map-ui.md)
- **Related:** [ADR-0056](0056-saved-tours-with-unavailable-caches.md) (unavailable caches), [ADR-0044](0044-walked-activities-and-learned-statistics.md) (walks), [FR-I19](../requirements/ingest.md) (Adventure Lab completion), [ADR-0053](0053-freshness-check-for-tour-and-walk-reads.md) (freshness)

## Context

A cache is found for a user when `cache_finds` holds a row for it. Rows come
from three sources: `manual` (*Mark as found* in GCTP), `gpx-finds-import` (a
geocaching.com My Finds pocket query) and `adventure-lab` (Lab2Gpx completion).
One row per cache: the first source to write it won.

The owner asked for two things:

1. A tour not walked yet should show how many of its caches are still to be
   found. A walk may not have been recorded, or caches were found on another
   day — a recorded walk isn't the only sign a tour is done.
2. The user chooses what "found" means: GCTP's status (including caches marked
   found in the app), or only the official geocaching.com and Adventure Lab
   status. And the cache popup says where a find comes from.

## Decision

1. **One choice per user, everywhere.** `users.found_source`: `gctp`
   (default — every find) or `official` (only `gpx-finds-import` and
   `adventure-lab`). Set on the Account page (*Found status*), read and written
   through `/auth/profile` (`foundSource`). It applies to every place that asks
   "found?": the map's found flag and dimming, which caches discovery and the
   density overlay leave out, Adventure Lab completion, walk outcomes and the
   tour counts.
2. **A view applies it.** `effective_finds` = `cache_finds` joined to the
   user, keeping manual rows only under `gctp`. Readers query the view instead
   of the table, so the rule lives in one place and no service has to pass the
   choice along. The planner inlines the join; the primary-key lookups stay.
3. **Official finds take over manual ones.** A My Finds import or an Adventure
   Lab sync updates a `manual` row's source instead of skipping it, so a cache
   marked in GCTP first still counts as officially found later. Insert counts
   still report only new rows.
4. **Tours count their finds.** Every tour read carries `foundCount` and
   `stillToFind` (not found, row present, not archived — a disabled cache still
   counts); the detail also `foundCacheIds`. **Done** = a recorded walk, or
   every cache that can still be found is found (`foundCount > 0 &&
   stillToFind = 0`). The map's saved-tours menu and the My Tours filter say
   **To do** / **Done** (was *Not walked* / *Walked*); a tour needs an update
   (ADR-0056) only while it isn't done.
5. **Shown.** My Tours: *5 of 18 still to find* on a tour to do, *all found* on
   one done without a walk. Opened tour: the same line above the plan, and
   found stops faded on the map.
6. **The popup says where a find comes from.** `GET /caches/:id` carries
   `findSource` (the raw row's source, whatever counts): *Found on
   geocaching.com.*, *Completed in Adventure Lab.*, or *marked in GCTP only*;
   under `official` a GCTP mark is shown as not counting, and *Mark as found* /
   *Unmark* are off (a mark wouldn't count; an official find isn't ours to
   remove).
7. **Freshness** (ADR-0053) includes `found_source`, so switching it changes
   every tour/walk read's ETag.
8. **Planning never routes a found cache.** Discovery already leaves found
   caches out, but replanning a saved tour or a cluster found since discovery
   still hands them to the planner. `ToursService.planLoop` removes them before
   either planner runs and reports each as a `found` drop (*Left out — you've
   already found it*; the plan panel counts them), and completing an Adventure
   Lab adds only its unfound stages (FR-I19). With fewer than two caches left to
   find, the plan is refused with a message saying so.

## Consequences

- One meaning of "found" across the map, planning and tours, chosen by the
  user. Under `official`, caches marked found only in GCTP come back into
  discovery and onto the map until a My Finds import confirms them.
- Manual rows written before this change that are also official stay
  `manual` until the next My Finds import or Adventure Lab sync upgrades them.
- Every tour read runs two more small subqueries per tour (index lookups on
  `cache_finds`).
- *Done* no longer means *walked*: a tour found in full without a recorded
  walk is done; one walked with caches left to find is still done (the walk
  says how it went).

## Alternatives considered

- **One row per source** (primary key with `source`). More faithful, but every
  reader and the unmark flow would need to handle several rows; the take-over
  rule gives the same answer for both choices.
- **Pass the choice through the services** (a parameter on every query).
  Rejected: many call sites, easy to miss one; the view can't be bypassed by
  accident.
- **A setting per device or per route profile.** Rejected by the owner: it's
  a property of the user's account, like the GC user GUID.
- **Count all-found tours as a separate state.** Rejected by the owner: done
  is done.
