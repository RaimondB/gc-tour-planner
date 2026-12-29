# Architecture Decision Records

We use lightweight ADRs (Michael Nygard style) to record decisions whose _why_ is non-obvious from the code.

**When to write an ADR:** any decision a future contributor (or future-you) would reasonably challenge — choice of framework, choice of license, choice of algorithm class, replacing a popular tool with a less popular one. Don't write one for naming, formatting, or routine refactors.

**Naming:** `NNNN-short-kebab-slug.md`, NNNN sequential and never reused.

**States:** `Proposed` → `Accepted` / `Rejected` → `Superseded by ADR-XXXX`. Never delete or rewrite a superseded ADR — write a new one that references it.

| #                                                             | Title                                                         | Status                                        |
| ------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------- |
| [0001](0001-stack-choices.md)                                 | Tech stack (TypeScript + NestJS + React + PostGIS)            | Accepted                                      |
| [0002](0002-planner-strategy-interface.md)                    | Pluggable `TourPlannerStrategy`                               | Accepted                                      |
| [0003](0003-license-gplv3.md)                                 | License: GPL-3.0-or-later                                     | Accepted                                      |
| [0004](0004-valkey-over-redis.md)                             | Use Valkey instead of Redis                                   | Accepted                                      |
| [0005](0005-timefold-solver-sidecar.md)                       | Timefold as the solver-backed `TourPlannerStrategy`           | Accepted                                      |
| [0006](0006-docs-restructure-and-sync-policy.md)              | Docs restructure into per-area subdirectories + sync policy   | Accepted                                      |
| [0007](0007-precompute-walking-paths-on-upload.md)            | Precompute walking paths + landuse on GPX upload              | Accepted                                      |
| [0008](0008-self-host-overpass.md)                            | Self-host Overpass as a compose sidecar (shared with dev)     | Superseded by ADR-0009                        |
| [0009](0009-osm2pgsql-replaces-overpass.md)                   | Replace self-hosted Overpass with osm2pgsql + PostGIS         | Accepted; daily-diff path amended by ADR-0010 |
| [0010](0010-unified-osm-refresh.md)                           | Unified OSM refresh (drop daily landuse replication)          | Accepted                                      |
| [0011](0011-osm-parking-facilities.md)                        | OSM parking facilities table via the osm2pgsql pass           | Accepted                                      |
| [0012](0012-car-accessible-roads-for-nearest-road-parking.md) | Car-accessible road filter for nearest-road parking           | Accepted                                      |
| [0013](0013-walkable-cycleways-in-foot-profile.md)            | Walkable cycleways in the OSRM foot profile                   | Accepted                                      |
| [0014](0014-planner-compute-worker-pool.md)                   | Planner CPU work on a worker-thread pool (piscina)            | Accepted                                      |
| [0015](0015-isolated-network-dedicated-cloudflare-tunnel.md)  | gctp on an isolated network behind its own Cloudflare Tunnel  | Accepted; auth premise amended by ADR-0023    |
| [0016](0016-staged-dependency-upgrades.md)                    | Staged dependency upgrades (clusters, not big-bang)           | Accepted                                      |
| [0017](0017-nestjs-11-express-5-migration.md)                 | Migrate to NestJS 11 + Express 5 (+ multer 2)                 | Accepted                                      |
| [0018](0018-zod-4-shared-wire-contract.md)                    | Migrate to zod 4 (the shared wire contract)                   | Accepted                                      |
| [0019](0019-frontend-majors-react-vite-maplibre.md)           | Frontend majors: React 19 + Vite 8 + maplibre-gl 5 + Vitest 4 | Accepted                                      |
| [0020](0020-typescript-6.md)                                  | Migrate to TypeScript 6.0                                     | Proposed                                      |
| [0021](0021-auth-and-session-strategy.md)                     | Authentication & session strategy (argon2 + Valkey sessions)  | Accepted                                      |
| [0022](0022-tour-sharing-link-security.md)                    | Read-only tour sharing & link security                        | Proposed                                      |
| [0023](0023-staged-cloudflare-access-tunnel-removal.md)       | Staged removal of the Cloudflare Access gate (and Tunnel)     | Proposed                                      |
| [0024](0024-reticle-map-interaction.md)                       | Reticle map interaction for the Find step                     | Accepted                                      |
| [0025](0025-single-projection-planar-distance.md)             | One equirectangular projection per request for planning dist. | Accepted                                      |
| [0026](0026-boundary-spanning-clusters.md)                    | Boundary-spanning clusters (grow past the search radius)      | Accepted                                      |
| [0027](0027-icon-system-lucide.md)                            | Lucide as the app-wide UI icon set                            | Accepted                                      |
| [0028](0028-pwa-installability-offline-and-native-share.md)   | PWA install, offline saved tours, native GPX share            | Accepted                                      |
| [0029](0029-frontend-offline-resilience-caching-and-state.md) | Frontend offline resilience: caching, SW navigation, state    | Accepted                                      |
| [0030](0030-cloudflare-web-analytics.md)                      | Cloudflare Web Analytics (cookieless, prod-only beacon)       | Accepted                                      |
| [0031](0031-per-environment-app-identity-and-icon-split.md)   | Per-environment app identity + split display/maskable icons   | Accepted                                      |
| [0032](0032-service-worker-mediated-gpx-download.md)          | Service-worker-mediated GPX download in installed PWAs        | Accepted                                      |
| [0033](0033-machine-ingestion-api.md)                         | Machine ingestion API for external source adapters            | Accepted                                      |
| [0034](0034-adventure-lab-collapse.md)                        | Collapse Adventure Labs to one node for clustering + the map   | Accepted                                      |
| [0035](0035-compositional-marker-model.md)                    | Compositional marker model & colour-blind-safe palette         | Accepted                                      |
| [0036](0036-osm-place-names.md)                               | OSM place names (settlement nodes + named landuse) for tour naming | Accepted                                  |
| [0037](0037-location-awareness-and-follow-mode.md)            | Location awareness, nearby tours & follow-mode navigation     | Accepted                                      |
| [0038](0038-exclude-saved-tour-caches-from-discovery.md)      | Exclude saved-tour caches from cluster discovery (default on)  | Accepted                                      |
| [0039](0039-route-profiles.md)                               | Route profiles (saved, server-side planning presets)           | Accepted                                      |
| [0040](0040-ad-hoc-walk-planning.md)                         | Ad-hoc walk planning: open path, deadline, rolling replan       | Accepted                                      |
| [0041](0041-e2e-in-ci-with-fake-osrm.md) | The full e2e run is in CI, on every PR with more than Markdown, against a fake OSRM | Accepted |
| [0042](0042-pwa-share-target-gpx-import.md)                  | PWA share-target import of GPX / Pocket Query zips             | Accepted                                      |
| [0043](0043-garmin-companion-app.md) | Garmin companion app: tours on the watch and the GPSMAP | Proposed |
| [0044](0044-walked-activities-and-learned-statistics.md) | Walked activities: import, actual route, learned planning statistics | Accepted |
| [0045](0045-privacy-policy-consent-and-data-deletion.md) | Privacy policy, consent and data deletion | Accepted |
| [0046](0046-planner-settings-profile-and-quick-tweaks.md) | Planner settings: profile for what stays, quick tweaks per tour | Accepted |
| [0047](0047-saved-tours-recognizable-on-the-map.md) | Saved tours recognizable on the map | Accepted |
| [0048](0048-draw-your-own-area.md) | Draw your own area (lasso) as a candidate cluster | Accepted |
| [0049](0049-import-panel-and-data-freshness.md) | "Your caches" import panel and data-freshness signal | Accepted |
| [0050](0050-cache-density-overlay.md) | Cache density overlay on H3 hexagons | Accepted |
| [0051](0051-off-path-stretches.md) | Off-path stretches: count them as walking, draw them dotted | Accepted |
| [0052](0052-garmin-personal-api-walk-sync.md) | Import walks from Garmin Connect through a separate sync service that keeps the key | Proposed |
| [0053](0053-freshness-check-for-tour-and-walk-reads.md) | Freshness check (ETag = the user's data version, 304) for the tour and walk reads | Accepted |
| [0054](0054-region-coverage-map-and-requests.md) | Region coverage map and region requests on the public page | Accepted |
| [0055](0055-osrm-mmap-and-clipped-regions.md) | OSRM memory-maps its graph; regions can be cut from a larger extract | Accepted |
| [0056](0056-saved-tours-with-unavailable-caches.md) | Saved tours with archived, gone or disabled caches: repoint replaced rows, flag, replan without them | Accepted |
| [0057](0057-found-status-source-and-tours-still-to-find.md) | Which finds count as found (GCTP or official only); tours' caches still to find, done = walked or all found | Accepted |
| [0058](0058-caches-probably-archived-by-staleness.md) | Caches newer pocket queries of their area leave out are probably archived: deleted, or kept hidden when a tour, walk or solved coordinates hold them | Accepted |
| [0059](0059-tour-caches-as-device-geocaches.md) | A tour's caches as a compact geocache GPX for devices that take one (with hints; Adventure Lab as Virtual Cache, parts of 35, once per tour revision) | Accepted |
| [0060](0060-modules-without-circles.md) | Modules don't import each other in a circle, and a unit test checks it | Accepted |
| [0061](0061-saved-map-for-offline-use.md) | A second map, from OpenFreeMap, that the user saves with a tour for offline use | Accepted |
