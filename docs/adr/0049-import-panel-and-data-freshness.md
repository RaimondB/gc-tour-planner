# ADR-0049 — "Your caches" import panel and data-freshness signal

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Raimond Brookman (owner)
- **Related:** [FR-I22](../requirements/ingest.md), [FR-W7](../requirements/web-app.md) (replaced), [FR-I15](../requirements/ingest.md) / [FR-I19](../requirements/ingest.md) (Adventure Lab import + completion), [FR-I21](../requirements/ingest.md) / [ADR-0042](0042-pwa-share-target-gpx-import.md) (batch + share import), [ADR-0046](0046-planner-settings-profile-and-quick-tweaks.md) (slide-in panel), [ADR-0048](0048-draw-your-own-area.md) (drawn area), [ADR-0045](0045-privacy-policy-consent-and-data-deletion.md) (privacy)

## Context

Importing and updating cache data lived inside the journey: the GPX/zip
dropzone sat above the filters in *Find caches*, and "Sync Adventure Labs
(this area)" in *Pick a cluster*. Neither said how old the data was. Caches
come from Pocket Queries the user downloads by hand (no API access), so data
silently ages; FR-W7 planned a once-per-session pop-up when the *latest import*
was over 7 days old, which says nothing about the area actually being planned.

The Adventure Lab sync made one Lab2Gpx request for the search circle, capped
at 50 adventures. In a dense or large area it silently stopped at 50, and
larger areas take longer: Lab2Gpx fetches every adventure not in its own
cache live (up to 10 s each), and with a user GUID — needed for completion —
partially completed adventures are never cached. A big circle could hit the
30 s timeout and fail outright.

Lab2Gpx's own limits ([wiki](https://github.com/mirsch/lab2gpx/wiki/Api) and
source): no enforced caps (`radius` > 0, `limit` ≥ 0 with 0 = unlimited,
default 300, paging GC's search 300 at a time); fair use asks for about one
second between requests. An area without labs returns an error ("No Adventure
Labs in Search Result"), not an empty file. Results come in GC search order,
roughly nearest-first by adventure start, not strictly.

## Decision

1. **A "Your caches" panel owns importing and updating.** A slide-in panel
   (the `SlideInPanel` of ADR-0046), opened from the header/menu in every
   step, with two sections:
   - **Caches** — upload (dropzone, zip/share import and results, FR-I21),
     *Open Pocket Queries ↗*, and the last import (when, PQ date, count).
   - **Adventure Labs** — *Update Adventure Labs for this area* (the sync job,
     with progress), the area's sync coverage, and a pointer to the GC user
     GUID setting completion needs (FR-I19).

   *Find caches* keeps search + filters only; with no caches at all it shows a
   single *Import caches* button that opens the panel.
2. **Freshness is judged for the area being planned.** "The area" is the
   search circle in *Find caches*; in *Pick a cluster* it narrows to the chosen
   cluster or the drawn area when there is one (else the circle). Only the
   caches the search returns count (the user's filters apply).
   - **Caches:** each cache carries a `dataDate` (the PQ generation time
     `source_exported_at`, else `last_seen_at`) on the `/caches` wire shape, so
     the client judges any subset without another request. Stale = more than a
     quarter of the area's caches are older than **7 days**.
   - **Adventure Labs:** per-stage dates can't tell when labs were last synced
     (a byte-identical Lab2Gpx answer is a dedup skip, FR-I12) and can't see
     adventures never fetched. So each sync records the circles it fully
     covered, and `GET /adventure-labs/coverage` returns the share of an area
     covered by syncs in the last **14 days**. Stale = under 75 % covered, when
     the area has labs or was never synced.
3. **The signal sits where the data is used.** An amber line in *Find caches*
   and a note in *Pick a cluster*: e.g. *Cache data here is up to 23 days old
   (40 of 120 not updated in 7 days) · Update*. Caches → *Update* opens the
   panel at upload / Pocket Queries (no automatic fetch without the GC API);
   labs → *Update Adventure Labs here* runs the sync for that area in one tap.
   Nothing shows when the data is fresh or the lookup fails. This **replaces
   FR-W7's app-open pop-up**.
4. **The lab sync splits big areas.** The target circle is pre-split into
   circles of at most 5 km radius (7 half-size circles cover a circle), inner
   ones first. Each request asks for at most 100 adventures; one that returns
   exactly its limit, or times out, is split again. Requests run one at a time
   with a 1 s pause, at most 20 per sync. A fully fetched circle is recorded as
   covered; the result reports what wasn't (*the outer part wasn't reached —
   narrow the circle or update again*) instead of a bare "Done". "No labs here"
   counts as covered and empty.
5. **Sync coverage is personal data.** The covered circles say where a user
   planned, so `adventure_lab_sync_areas` is listed in `personal-data.ts`,
   named on `/privacy` (bumped `PRIVACY_VERSION`), deleted with the account,
   and pruned after 60 days (only the last 14 count).
6. **A data-age map shows where to update, on H3 hexagons.** A *Data age*
   map switch (also *Show where on the map* in the notice and in the panel)
   overlays the user's cache data as [H3](https://h3geo.org/) cells. The API
   bins the view's caches with `h3-js` (`latLngToCell`, `cellToBoundary`;
   Apache-2.0) and returns only cells that hold caches: count, how many are
   older than 7 days, the oldest date, and a **band** from the cell's
   75th-percentile age (≤ 7 / ≤ 30 / ≤ 90 days / older). The nearest-rank
   75th percentile exceeds 7 days exactly when more than a quarter of the
   cell is older than 7 days, so a cell reads stale where the notice would.
   The resolution follows zoom (res 4–9, about 45–115 px per hexagon); the
   API refuses a view of more than 20 000 cells. Counted: the same caches the
   default map shows (no archived, disabled, found or Adventure Lab).
   Hexagons don't take taps (a tap in *Find caches* still moves the search
   circle, and the notice then gives the details); desktop hover shows them.
   (Later: the switch became *Data age* in a Map overlay menu, next to
   *Cache density* — [ADR-0050](0050-cache-density-overlay.md).)

## Consequences

- Import is findable from every step and no longer crowds *Find caches*.
- The user sees stale data where it matters and can act in one or two taps;
  caches still need a fresh Pocket Query by hand.
- A big-area lab sync takes longer (≈ 1 s pause per request) but is complete
  or honest about what it missed, and no single request is big enough to time
  out the whole sync.
- `/caches` grows by one short date per cache.
- One new runtime dependency in the API (`h3-js`, no dependencies); no new
  table and no stored data for the map.

## Alternatives considered

- **Keep FR-W7's global pop-up.** Interrupts on open and judges the wrong
  thing (the last import, not the planned area).
- **A server-side freshness endpoint for caches.** The client already holds
  the area's caches; a date per cache lets it judge any subset (cluster, drawn
  area) with no extra request.
- **One large Lab2Gpx request (`limit: 0`).** Simple, but slow and fragile for
  big areas, and against Lab2Gpx's fair-use request.
- **A density heatmap for data age.** A heatmap adds up points, so busy
  areas glow whatever their age; equal-area cells coloured by age don't.
- **`h3-pg` (H3 inside Postgres).** Binning in SQL, but a custom Postgres
  image for dev, UAT, prod and Testcontainers; the view's few thousand
  points bin in milliseconds in Node.
- **A journey step 0 for importing.** Import is occasional maintenance, not a
  step of every plan.
