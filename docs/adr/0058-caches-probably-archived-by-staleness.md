# ADR-0058 — Caches probably archived, judged by staleness

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** Raimond Brookman (owner)
- **Requirements:** [FR-I10](../requirements/ingest.md) (staleness guard), [FR-I22](../requirements/ingest.md) (data freshness), [FR-P2.5](../requirements/persistence-sharing.md) (tours with unavailable caches)
- **Related:** [ADR-0056](0056-saved-tours-with-unavailable-caches.md) (archived / gone caches in tours), [ADR-0049](0049-import-panel-and-data-freshness.md) (data date), [ADR-0057](0057-found-status-source-and-tours-still-to-find.md) (found status)

## Context

GCTP only learns that a cache is archived when an import says so. A Pocket
Query never does: it leaves archived caches out. My Finds lists archived
caches, but only the ones the user found. So an archived cache the user hasn't
found keeps its row, stays on the map, and gets planned into tours. The owner
hit this with GC7MQ6X in a saved tour: archived on geocaching.com, still
active in GCTP.

The trace it leaves is silence. Its data date (the Pocket Query generation
time, else when it was last seen — ADR-0049) stops moving while the caches
around it keep being refreshed by newer imports. GC7MQ6X: data from 25 May,
while all 7 unfound Traditionals within 1 km have data from December.

Silence is not proof. Pocket Queries can be cut differently (another centre,
another radius, a type or D/T filter, the 1 000-cache cap clipping an edge), so
a cache can drop out of the imports while it still exists. Whatever is
decided must be wrong safely: never losing a tour, a walk or the user's own work, and
undone by the next import that has the cache.

## Decision

1. **The rule.** An unfound cache (not an Adventure Lab stage, not archived)
   is **probably archived** when, among the user's unfound, non-archived,
   non-Lab caches within **1 km** (any type), at least **5** exist and at
   least **90 %** have a data date at least **7 days** newer than its own.
   - *Unfound* follows the user's found-source choice (`effective_finds`,
     ADR-0057). Found caches are refreshed by My Finds, which says nothing
     about which areas a Pocket Query covered, so they are neither judged nor
     evidence.
   - *90 %*: a Pocket Query edge (another centre or radius, the 1 000-cache
     cap) leaves a mix of new and old neighbours, which stays under the bar.
   - Adventure Lab stages are left out: Lab2Gpx re-delivers whole adventures
     and dedup skips unchanged answers (FR-I12), so their dates don't move.
2. **Judged at import.** `judge_probably_archived(owner, area, delete)` (SQL,
   migration `1790500000000`) runs after every Pocket Query import for the
   caches within 1 km of the import's caches — not after My Finds,
   solved-coordinate or Adventure Lab files. It sets
   `caches.probably_archived_at`, and clears it where the rule no longer holds.
3. **Deleted when nothing depends on it.** In the same step a marked cache is
   **deleted**, unless a saved tour holds it, a walk visited it, it has the
   user's solved coordinates, or it has a find. Those stay, marked: hidden
   like archived caches, and shown in their tour as **probably archived**.
   Deleting cascades the cache's attributes, waypoints, walking legs,
   precompute state and landuse rows. A later import that has the cache again
   inserts it anew (a deleted one) or clears its mark (a kept one).
4. **Kept caches look like archived ones, said differently.** Hidden from the
   map's search and so from discovery, planning and the density overlay, and
   from the data-age grid (FR-I22). In a tour: an unavailable cache (ADR-0056)
   with status `probably-archived` — grey stop with a red ring, counts as dead
   (*Needs update* while not done, left out by *Replan without them*), not
   counted as still to find. Popup: *Probably archived — your newer pocket
   queries around here no longer include it.*
5. **Reported.** The upload result (`stats.probablyArchived`) says how many
   were removed and how many kept hidden.
6. **The migration only marks.** It judges every user's caches once without
   deleting; deleting waits for the next import of each area.
7. **Freshness** (ADR-0053) includes how many caches are marked.

## Measured on UAT data (2026-12-19)

15 738 unfound, non-Lab caches over two users. This rule (any type, ≥ 5,
90 %) marks **50**, including GC7MQ6X (10 of its 10 unfound neighbours are
newer). 8 122 caches still have May data, but their neighbours are just as
old, so none of them is marked. Other variants: same type only → 24;
≥ 5 and 75 % → 111; 500 m → 17.

## Consequences

- Archived caches the user hasn't found leave search and planning at the
  next import of their area, without the GC API.
- **Wrong deletes are possible** when a narrower Pocket Query cuts a cache
  out (a type or D/T filter). The cache returns with the next import that
  includes it, as a new row; anything that referenced it was kept anyway.
- **Archived together, missed together:** stale caches count as old
  neighbours of each other, so a series archived at once (5 of 20 caches in an
  area) stays under 90 % and isn't caught.
- Areas that are never re-imported are never judged; the freshness notice
  (FR-I22) tells the user their data there is old.
- One more judging query per Pocket Query import, bounded by its area (the
  location index serves both the area and the 1 km neighbour lookups).

## Alternatives considered

- **Mark and hide only, never delete.** Safer, but the owner chose to clean
  up: rows nothing depends on are deleted, referenced ones are kept marked.
- **Same type only as evidence** (robust to a type-filtered Pocket Query):
  24 instead of 50 on UAT; the owner chose the broader rule.
- **Age alone** (not seen for N days). Rejected: every area the user simply
  hasn't re-imported would go stale at once.
- **Compare against the import's own area** (cache inside the PQ's circle but
  not in it). Rejected: the GPX doesn't carry the PQ's centre, radius or
  filters, only its caches.
