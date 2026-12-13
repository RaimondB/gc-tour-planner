# ADR-0051 — Off-path stretches: count them as walking, draw them dotted

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Raimond Brookman (owner)
- **Related:** [FR-T21](../requirements/tour-planning.md), [FR-M18](../requirements/map-ui.md), [ADR-0011](0011-osm-parking-facilities.md) (parking), [ADR-0022](0022-tour-sharing-link-security.md) (shared tours)

## Context

The owner walked a planned tour and found that one stretch, to stop #7, had
no path. The planner had drawn a straight 257 m line across a field as if it
were a path.

The cause was in how OSRM's answers were used. OSRM joins each coordinate to
the nearest mapped way and measures only between those join points. The
stretch from a cache to the path is in neither the distance nor the
geometry. Stop #7 was 253 m from the nearest way (OSM has nothing closer:
the area is farmland), and it joined the same bit of road as stop #6. So
OSRM reported the two caches as 28 m apart on foot, while they are 257 m
apart in a straight line. Below 40 m the planner treats caches as one stop
(meant for Adventure Lab stages at the same spot), so it merged #6 and #7
and drew the straight line it uses between such stops.

The owner's intended route was along the field edge; OSM has a klompenpad
nearby but not that stretch. The owner asked to fix the bug and to show any
part of a tour that isn't in OSM as a dotted line, so they know it might
not be walkable.

## Decision

1. **Off-path stretches count as walking.** The OSRM client adds the
   distance from each requested point to where OSRM joined it to the
   network: `/table` cells get the source's and destination's join distances
   (from OSRM's `sources` / `destinations`), and `/route` legs get the first
   and last waypoint's. Seconds grow at 1.4 m/s. Every consumer (discovery,
   the matrix, parking, the walk planner) gets the corrected numbers from one
   place. A walking distance is then never much shorter than the straight
   line, so co-location (40 m) only merges caches that are really close.
2. **Straight across when closer to each other than to any path.** If two
   points are closer together than the sum of their join distances, the walk
   is the straight line between them, all off-path (two stages in the same
   meadow don't walk to the road and back). Not for multi-point routes,
   whose middle points shape the route.
3. **Legs carry their off-path ranges.** A leg's geometry now runs from the
   real endpoints: the off-path stretch is added to each end that's at least
   1 m off. `PlanLeg.offPath` (and each alternative's) lists the inclusive
   vertex ranges `[start, end]` that follow no mapped way. The straight line
   between co-located stops is also marked. Optional on the wire, so tours
   saved before this simply have none.
4. **The map draws them dotted.** `TourLayer` cuts each leg into on-path and
   off-path pieces; the off-path pieces draw as dots in the tour colour on
   the usual white casing. Leg swaps and via-route drags keep the chosen
   route's ranges, and a saved tour keeps them.
5. **A note when it matters.** When the off-path runs of 25 m or more add up
   to something, the tour panel says *Dotted on the map: about 610 m with no
   mapped path. It may not be walkable — check on the spot.* Shorter runs (a
   cache a few steps into the bushes) are normal and get dots but no note.
6. **Shared tours too, without per-leg detail.** The public `SharedTour`
   gets `offPath`: the ranges re-indexed onto its polyline, which reveals
   nothing the polyline doesn't. Older plans whose polyline isn't the join of
   their legs get none (drawn solid).
7. **Old cached distances are retired.** `route_legs` rows are tagged with
   the OSRM extract version; the API now appends a rules revision
   (`+offpath1`), so rows computed the old way miss like after a new extract
   and are recomputed on demand.

## Consequences

- Tours no longer hide off-path walking: distances, time budgets and the
  drop reasons include it, so a cache far from any path costs what it costs
  (in the reported tour, about 1.1 km extra with a 10 km budget, where it
  was dropped for budget; with 12 km it was included and dotted).
- Every leg is a little longer (a few metres to each cache), so totals grow
  slightly.
- The first plans after deploying recompute their distances from OSRM (the
  cache misses once).
- The fix for a missing path is to add it to OSM; after the next extract the
  planner routes along it and the dots go away.

## Alternatives considered

- **Reject legs much shorter than the straight line.** Catches this case but
  throws the leg away instead of measuring it; caches off the network would
  become unreachable.
- **Require a straight-line check for co-location only.** Fixes the merge
  but leaves every off-network distance too short and the line still drawn
  as a path.
- **Store the join distance per cache.** One lookup per cache instead of
  per request, but a migration and another cache to keep in step with the
  extract; OSRM already returns the numbers with every answer.
- **Import klompenpaden or other route data.** Copyrighted by their
  publishers and still incomplete; OSM is where missing paths belong.
