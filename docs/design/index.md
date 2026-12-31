# Design

Concrete-level design — schemas, API shapes, algorithms. Read [../requirements/](../requirements/index.md) for _what_, [../architecture/](../architecture/index.md) for _how systems fit_, and the ADRs for _why we chose_ what we chose.

## Parts

- [Data model](data-model.md) — Postgres + PostGIS tables, spatial helpers, row-level access
- [API surface](api-surface.md) — selected endpoints with zod schemas
- [Auth + saved tours + sharing](auth-and-sharing.md) — M6 session model, guard swap, public-endpoint inventory, sharing links
- [Tour planning](tour-planning.md) — `GreedyTspPlanner` algorithm (Pass 1 + Pass 2)
- [Privacy](privacy.md) — privacy policy page + operator config, consents, data export, account deletion (ADR-0045)
- [Companion devices](devices.md) — the companion-device integration: device-code pairing, per-device tokens, compact device API, course contract, device names, walk sync from a device, tours kept on a device, other brands (ADR-0043)
- [Region coverage + requests](coverage.md) — Geofabrik outlines → `coverage_areas`, `POST /region-requests` rules, H3 demand on `GET /coverage`, operator CSV + 24-month purge (ADR-0054)
- [Walked activities](activities.md) — import a recorded walk (GPX), visits, stops, moving speed, matching it to a saved tour, ad hoc tours (ADR-0044)
- [Walk planning](walk-planning.md) — ad-hoc walk replan: open-path orienteering to a return point before a deadline (ADR-0040)
- [Precompute](precompute.md) — upload-triggered `walking-precompute` + `overpass-refresh` jobs and `cache_precompute_state` lifecycle
- [GPX parsing](gpx-parsing.md) — Pocket Query + generic GPX
- [OSM context — Overpass](osm-overpass.md) — landuse fetch, cell scheme, hard-filter integration
- [Routing — OSRM](routing-osrm.md) — leg/matrix cache, foot profile
- [Frontend implementation notes](frontend.md) — TanStack Query keys, URL state, map layers
- [UX strategy](ux-strategy.md) — map-first command panel + journey rail, advanced-options & admin-tools placement, map-interaction model, mobile bottom sheet
- [Word list](words.md) — the words and writing rules for every text people see
- [Conventions](conventions.md) — naming, errors, logging, migrations, tests
- [Open design questions](open-questions.md) — deferred decisions
