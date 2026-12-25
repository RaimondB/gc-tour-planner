# ADR-0050 — Cache density overlay on H3 hexagons

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Raimond Brookman (owner)
- **Related:** [FR-M17](../requirements/map-ui.md), [ADR-0049](0049-import-panel-and-data-freshness.md) (data-age map, the H3 setup this reuses), [ADR-0048](0048-draw-your-own-area.md) (draw your own area), [ADR-0038](0038-exclude-saved-tour-caches-from-discovery.md) (skip saved-tour caches), [FR-T15](../requirements/tour-planning.md) (Adventure Labs in clustering)

## Context

Discovery ranks clusters by its own rules, but the owner often wants to
look at the map and spot good walking areas by eye, then draw an area
([ADR-0048]) or hand-pick a set. Cache markers alone don't show it well: at
the zoom where a whole region fits, markers overlap or are grouped, and a
dense patch of found or already-toured caches looks like a good one. The
owner asked for a second overlay, next to the data-age map, that shows
cluster density so that a manual search finds candidate clusters quickly.

## Decision

1. **Count what a short walk reaches, on H3.** The API bins the caches at
   H3 resolution 8 (cells about 0.8 km across) and gives each cell the sum
   over its `gridDisk(cell, 1)`: the cell and its six neighbours, a patch
   about 2.5 km across that reaches about 1 km from its centre. So the value
   means "caches within a short walk of here", and an empty cell next to
   caches gets a value too, which makes hotspots read as areas, not single
   cells. `h3-js` as in ADR-0049, no new dependency.
2. **Coarser zooms show the best patch.** Below the zoom where res 8 is
   about 45–115 px across, the display resolution follows the data-age
   mapping (res 5–7) and each displayed cell shows the **maximum** of its
   res-8 children, not the sum. The number keeps one meaning at every zoom
   (the best short-walk patch inside), so zooming out doesn't inflate it.
   The overlay is off below zoom 7.
3. **The pool is discovery's pool.** Counted: the caches discovery would
   consider with the current filters and profile — the hard filters (types,
   attributes, D/T, solved mysteries only, tool caches), found caches left
   out, caches in saved tours left out when the profile skips them
   ([ADR-0038]), and Adventure Labs counted once per adventure when they join
   clustering ([FR-T15]) or not at all when they don't. Landuse preferences
   are not applied: they score, they don't filter. So a hotspot is somewhere
   discovery could actually make a cluster.
4. **Bands, with the low end faded.** Cells below 5 aren't drawn. Bands
   5–9, 10–19, 20–39 and 40+ go from faint to strong purple (a colour no other
   map layer uses); the count is printed in cells from 10. Desktop hover says
   *23 caches within a short walk*; hexagons don't take taps (as in
   ADR-0049).
5. **One overlay at a time, from one menu.** The *Data age* switch becomes
   a **Map overlay** button (same hexagon icon and place) that opens a small
   menu: *No overlay*, *Data age*, *Cache density*. Two hexagon layers on top
   of each other would be unreadable, so they exclude each other. The choice
   is remembered in the browser for the account (`map-overlay`; the old `show-data-age`
   is migrated). *Show where on the map* in the stale-data notice still picks
   *Data age*. Each overlay has its own legend in the same place.
6. **`POST /tours/density-grid`.** The request carries the view, the
   resolution and the pool settings (`hardFilters`,
   `includeAdventuresInClustering`, `excludeSavedTourCaches`), so it is a
   POST like `/tours/clusters`. It lives in the tours module, which already
   reads caches and saved tours. The API fetches the view plus a margin of
   the ring, so cells at the view's edge count their outside neighbours, and
   refuses a view of more than 20 000 cells. Nothing is stored.

## Consequences

- A manual search starts from the overlay: find a strong patch, draw around
  it or zoom in and pick.
- The overlay agrees with discovery's input, so a patch that is dense only
  in found or toured caches doesn't light up.
- The data-age map moved one tap deeper (open the menu, pick it); the notice
  link still goes straight to it.
- One more POST per settled pan or zoom while the overlay is on (cached per
  view and settings, like the data-age grid).

## Alternatives considered

- **A MapLibre `heatmap` layer on the cache points.** Built in, but its
  intensity depends on zoom and kernel radius, it has no number to read, and
  it needs every point on the client at low zoom.
- **Count per cell, no ring.** Cell edges cut real clusters in two, and the
  map turns into a checkerboard of 2s and 3s.
- **Sum the children at coarse zooms.** The number would grow as you zoom
  out and stop meaning "a walk's worth".
- **Run discovery for the view.** The real answer, but seconds per view and
  OSRM-bound; density is a quick hint that discovery then confirms.
- **Both overlays at once.** Two hexagon grids at different resolutions
  overlap; one at a time is clearer.
