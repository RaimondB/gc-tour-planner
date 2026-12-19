# ADR-0055 — OSRM memory-maps its graph; regions can be cut from a larger extract

- **Status:** Accepted
- **Date:** 2026-12-18
- **Deciders:** Raimond Brookman (owner)
- **Related:** [ADR-0009](0009-osm2pgsql-replaces-overpass.md) (osm2pgsql import), [ADR-0010](0010-unified-osm-refresh.md) (one PBF, one refresh), [ADR-0013](0013-walkable-cycleways-in-foot-profile.md) (foot profile), [ADR-0054](0054-region-coverage-map-and-requests.md) (coverage map)

## Context

Coverage grows by region (ADR-0054 makes demand visible). Two things made
each new region expensive:

1. **Memory.** `osrm-routed` loaded the whole graph into RAM. A deployment
   covering two regions held ~4 GiB resident for routing alone, and every
   added country raises that, even when few people plan there.
2. **Granularity.** Regions were whole Geofabrik extracts. Some useful areas
   have none of their own — Skåne (Sweden) is ~5 % of the Sweden extract, and
   Geofabrik has no subregions for Sweden. Adding it meant hosting all of
   Sweden.

Measured on a two-region graph (MLD): with `--mmap`, `osrm-routed` starts at
a few MB and holds ~1 GiB after queries spread over the area; `/table`
timings (300×300) are the same as fully loaded (they are compute-bound); a
`/route` in an area not queried before pays +30–65 ms once (pages read from
disk), then matches. A Skåne graph cut from Sweden is ~350 MB of OSRM files
and ~0.25 GiB fully loaded.

## Decision

1. **`osrm-routed --mmap` by default** (`OSRM_MMAP=1`; `0` loads the graph
   into RAM as before). Graph pages are cached by the kernel and dropped
   for quiet areas under memory pressure, so resident memory follows where
   people plan, not the area covered. The OSRM data volume must stay on
   SSD: a cold area costs page reads. The container's memory limit stays
   sized for preprocessing (`osrm-extract` peaks far higher than routing).
2. **Clipped regions.** An `OSRM_REGIONS` entry may be
   `<parent>/<name>=r<relation id>`: download Geofabrik's `<parent>`
   extract, cut it to the boundary of that OSM relation
   (`osmium getid -r` + `osmium extract -s smart`), and use the cut like
   any other region — merged with the others, routed, imported by
   osm2pgsql. The parent extract is deleted after cutting. Example:
   `europe/sweden/skane=r54409`.
   Regions may come from different days' snapshots (one added later, a
   clip cut from a newer parent). They share large objects — long-distance
   route relations, border ways — in different versions, which
   `osmium merge` keeps both of and osm2pgsql refuses ("relation id N
   appears more than once"). The merge is therefore followed by
   `osmium time-filter`, which keeps each object's newest version.
3. **One place for region paths.** The region list parsing and the PBF
   file names live in `infra/osm/regions.sh`, sourced by osm-prep, the
   OSRM entrypoint and the osm2pgsql import, instead of three copies that
   had to be kept in step by hand. Names of unclipped regions are
   unchanged, so existing volumes are reused.
4. **Coverage outline of a clipped region** (ADR-0054): the boundary
   relation exported as GeoJSON (`osmium export`) to
   `coverage/<parent>/<name>.geojson`. The api loads `.geojson` outlines
   next to Geofabrik's `.poly` ones and names the region from the
   relation's `name:en` (else `name`) when Geofabrik's index doesn't know
   it. Administrative boundaries run into territorial waters, like
   Geofabrik's outlines, so the outline includes sea.

## Consequences

- Adding a region costs mostly disk; RAM follows use. A deployment can
  cover more countries for the same host.
- Adding or removing any region still changes the merged PBF, so the whole
  graph is rebuilt (~10 min for two regions) and the landuse import must
  re-run (`LANDUSE_FORCE_REIMPORT=1`, or the unified refresh, ADR-0010) —
  osm2pgsql skips once it has imported. Separate graphs per group of
  regions, with the api choosing an OSRM instance by area, would remove
  that rebuild; not needed yet.
- A clip needs the parent extract once (Sweden: ~1.1 GB download) at each
  refresh. Its disk is freed after cutting.
- The relation id pins the boundary; a changed id gives a new file name,
  so an old cut is never reused for a different boundary.
