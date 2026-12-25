# ADR-0047 — Saved tours recognizable on the map

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Raimond Brookman (owner)
- **Related:** [ADR-0038](0038-exclude-saved-tour-caches-from-discovery.md) (discovery skips saved-tour caches), [ADR-0035](0035-compositional-marker-model.md) (marker model, palette, corner slots), [FR-M16](../requirements/map-ui.md), [FR-T16](../requirements/tour-planning.md)

## Context

Discovery skips caches that are already in a saved tour (ADR-0038, default on),
but the map gave almost no sign of it. Saved tours were drawn as a thin, faint
grey dashed line (45 % opacity), switched by a checkbox in the *Pick a cluster*
step only, and their caches looked like any other cache. The owner hit this on
UAT: a dense series of 16 caches showed on the map in *Find caches* but never
became a cluster. They were in a tour saved minutes earlier, and nothing said so.

## Decision

Saved tours get one visual language, **indigo** (`#3949ab`). Violet is reserved
for Adventure Labs and magenta for Letterboxes (ADR-0035). Indigo is distinct
from the cache type colours, the planned tour's deep orange, the cluster
orange and the search circle's blue.

1. **A saved tour's route reads as a route.** It's an indigo line, up to
   3.5 px wide with a white casing so it holds on any basemap, at about 75 %
   opacity. A **tour pin** marks its start at every zoom: the same indigo loop
   symbol as the cache badge (point 2), so one symbol means "saved tour". From
   zoom 13 the tour's name shows beside the pin. Text along the line was tried
   first and dropped: short urban loops with sharp turns rarely have a
   straight stretch long enough for it. Tapping the line or the pin opens the
   tour, as before: a tap on a marker still belongs to the marker.
2. **Caches in a saved tour carry a badge.** An indigo disc with a white ring
   (a loop) sits in the free **BR** corner slot. Status adornments are icons
   (ADR-0035); BR shows the demoted identity only inside an active tour, where
   TourLayer draws the cache instead. The cache popup says *In saved tour:
   “name”* with an *Open* link, one line per tour.
3. ***Pick a cluster* says what it skipped.** When the profile skips saved-tour
   caches, the step lists the caches of the current search that are in saved
   tours, per tour: *16 caches skipped — already in saved tour “Ede — 6.2 km ·
   18 caches” · Open*. The client derives this (search result ∩ the tours'
   cache ids), so discovery needs no new response field.
4. **Shown in every step, switched on the map.** Footprints are on by default
   in every step. The on/off switch moves from the *Pick a cluster* panel to a
   map control (*Saved tours*, a route icon on top of the right-hand button
   stack). The line, pin and badges follow the switch; the
   skipped note in point 3 does not, because it explains discovery.

`GET /tours/footprints` gains each tour's `cacheIds`. It stays one lean,
owner-scoped call (no plan JSON), and it is fetched whenever online, because
the skipped note needs it even with the drawing switched off.

## Consequences

- One more badge in the marker vocabulary. BR is free outside an active tour,
  so it doesn't collide with solved (TL), tool (TR) or disabled (BL).
- Footprints now carry cache ids: a few kB more per call for a user with many
  tours. They're the user's own tours, already stored, so the privacy policy
  is unchanged.
- The skipped note counts caches **in the current search result**. Discovery's
  pool can be smaller (the 2,000-cache cap, boundary growth), so the number is
  "caches here that discovery won't use", which is what the user needs to see.

## Amendment (2026-12-19) — walked filter on the map control

The owner asked for the map to show only the tours still to do, only the
done ones, or both. The *Saved tours* control becomes a menu instead of an
on/off switch: *All saved tours* (default, as before), *Not walked*,
*Walked*, *Hide saved tours*. "Done" is **walked**: at least one imported walk
(ADR-0044, FR-A2), the test My Tours already filters on. No separate
"mark as done" flag: it would be a second truth next to the walks.

- `GET /tours/footprints` gains each tour's `walkCount` (the same subquery as
  the summary's). Freshness already covers walks (ADR-0053), so an imported
  walk moves a tour from *Not walked* to *Walked* on the next read.
- Line, pin and badges follow the filter; the popup line and the skipped note
  (point 3) still cover every saved tour.
- The filter is remembered in the browser for the account (`saved-tours-filter`); show/hide
  stays where it was, in the planner's display toggles. Neither is part of a
  route profile, and neither goes in the URL — the planner map's other
  display toggles aren't either.

Later the same day ([ADR-0057](0057-found-status-source-and-tours-still-to-find.md)):
the choices became *To do* / *Done*, and done also covers a tour whose caches
are all found without a recorded walk.

## Alternatives considered

- **Hide saved-tour caches from the map.** Rejected: ADR-0038 keeps them
  visible on purpose, so you can see what's taken.
- **A new discovery response field listing the skipped caches.** Rejected for
  now: the client already has both sets, so it would only add API surface.
- **Recolour saved-tour caches.** Rejected: colour means type (ADR-0035);
  membership is shown with an added badge, never by recolouring.
