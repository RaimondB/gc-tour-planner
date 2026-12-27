# ADR-0048 — Draw your own area (lasso) as a candidate cluster

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Raimond Brookman (owner)
- **Related:** [FR-T20](../requirements/tour-planning.md), [FR-T14](../requirements/tour-planning.md) (manual & editable clusters), [ADR-0038](0038-exclude-saved-tour-caches-from-discovery.md) (skip saved-tour caches), [ADR-0046](0046-planner-settings-profile-and-quick-tweaks.md) (quick tweaks), [ADR-0024](0024-reticle-map-interaction.md) (map interaction)

## Context

A user often knows where they want to walk: a wood, a park, one side of a
river. Discovery finds clusters by its own rules (density, distance budget,
landuse), and the only way to plan *exactly this area* was to shift-click
every cache into a manual set ([FR-T14]): slow for 30 caches, and impossible
on a phone, which has no shift key. The owner asked to draw a lasso on the map
and use what is inside as a candidate cluster, trimmed to the budget like any
cluster, so that raising the distance or time lets more of the area in.

## Decision

1. **Draw in *Pick a cluster*.** The step offers *Draw your own area* (a
   card at the top of its panel and a lasso button on the map). While drawing,
   one finger, the pen or the mouse draws a freehand outline; map panning,
   pinch and double-tap zoom are off, a second finger cancels, Esc cancels,
   and letting go closes the outline. The stroke is thinned (points under
   6 px apart dropped); an outline under 3 points or 2 000 m² is ignored, so a
   stray tap doesn't make an area. The click that ends the stroke is swallowed
   so it can't open a cache popup.
2. **The area is a candidate, not a filter.** The caches inside it come from
   the same cache query as the map (same filters, found caches left out like
   discovery), over the circle that covers the outline, so the area may reach
   past the search circle. Caches in saved tours are left out when the profile
   skips them ([ADR-0038]) and the card says how many. The card shows
   *Your area · N caches* with **Plan your area**, **Edit by hand** (copies the
   ids into the FR-T14 selection for shift-click refining), **Redraw** and
   **Clear**.
3. **Trimmed by the planner, not by the lasso.** *Plan your area* calls
   `planLoop` with the area's ids (`clusterId: "area"`), like a cluster: Pass 2
   trims to the distance and time budget, and dropped caches get their reasons
   ([FR-T13]). **Replan** of an area plan sends the whole area again, not only
   the caches the last plan kept, so after raising the distance or time
   (quick tweaks, ADR-0046) more of the area joins the tour.
4. **The 50-cache cap is applied on the client, nearest the centre.**
   A tour holds at most 50 caches (`MAX_LOOP_CACHES`, exported from
   `@gctp/shared`). An area holding more sends the 50 nearest its
   centroid, and the card says so (*120 caches inside — planning the 50
   nearest its centre. Draw a smaller area to choose.*).
   *Changed 2026-12-27:* this holds for a drawn area only. A discovered cluster
   or a hand-picked set can be larger too, and the app used to send all of it,
   which the server refused. The server now takes up to 2 000 ids and plans the
   50 nearest their centre itself ([FR-T3.1](../requirements/tour-planning.md)).
   An area keeps its own cut, because only the app knows the outline. The caches
   it cuts aren't sent, so they get no gray marker, and it cuts cache by cache,
   so it can split an Adventure Lab. The server then adds the missing stages
   where they fit, so planning the saved tour again can choose other caches.
5. **Kept in this browser, for the account.** The outline is stored in local
   storage (`drawn-area`, under the account's id) until cleared, so it survives a reload and a step
   change. It is drawn (orange dashed, the cluster accent) in *Pick a cluster*
   and under its plan in *Plan & export*; drawing ends when the step changes.
   It is not sent to the server and not saved with a tour — the planned tour
   is what gets saved.

## Consequences

- Planning a known area is a draw and a tap, on a phone too.
- An area plan behaves like a discovered cluster everywhere after planning
  (edit, save, share, export); only Replan knows its origin.
- The outline is personal-device state, not personal data on the server: no
  privacy-policy change.
- A cap of 50 still applies: a very large area plans its centre, and so does a
  large cluster or hand-picked set. For a large cluster, drawing an area is the
  way to choose which caches are planned. If the cap proves limiting, raising the cap is a planner-performance decision
  (Pass 2's `MAX_LOOP_CACHES`), not a UI one.

## Alternatives considered

- **Polygon filter on the server** (send the outline, filter in PostGIS).
  More exact for huge areas but a new API surface for a check the client can
  do over caches it already has; rejected for now.
- **Click-to-place polygon vertices.** Precise, but slow and fiddly on touch;
  freehand matches "draw around these".
- **Area as a search filter** (only show caches inside). Mixes two steps:
  the search circle is the pool, the area is a candidate within (or beside) it.

[FR-T13]: ../requirements/tour-planning.md
[FR-T14]: ../requirements/tour-planning.md
[ADR-0038]: 0038-exclude-saved-tour-caches-from-discovery.md
