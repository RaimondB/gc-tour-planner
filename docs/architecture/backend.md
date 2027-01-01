# Backend modules (NestJS)

Each module is a folder under `apps/api/src/`; most export a `*.module.ts`. DI keeps adapters swappable.

**The base.** Every module may use these; they never import a feature.

| Module | Responsibility |
|---|---|
| `config` | Settings from env that more than one module reads. A setting of one module stays in that module. |
| `database` | The Kysely connection and its DI token. |
| `queues` | The BullMQ queues: names, connection, retry settings, and the payload types that the sender and the worker share. |
| `file-reading` | Reads uploaded files in a worker thread, and gives uploads their turns ([ADR-0014](../adr/0014-planner-compute-worker-pool.md), [FR-I25](../requirements/ingest.md)). |

**The features.**

| Module | Responsibility | Notable boundaries |
|---|---|---|
| `auth` | Local (argon2id) + Google OAuth. **Valkey-backed sessions** keyed by an opaque id in an httpOnly `SameSite=Lax` cookie + double-submit CSRF. A **global `JwtAuthGuard`** (M6-α, live) authenticates every route by default; `@Public()` exempts the enumerated no-auth set. The old `DevUserMiddleware` is replaced by an `AUTH_DEV_BYPASS=1` path in the guard (non-prod only, for dev + e2e), for requests without a valid session. | Holds no third-party API creds; no OAuth tokens persisted (OAuth uses `jose` + native `fetch`, no extra library). Session model + the public-endpoint inventory: [design/auth-and-sharing.md](../design/auth-and-sharing.md), [ADR-0021](../adr/0021-auth-and-session-strategy.md). GC partner key lives in env, injected only into `sources/gc-com`. |
| `caches` | `GET /caches` — spatial+filter query against PostGIS; returns rows + a `clustersHint` grid bucket. | Hard filters → SQL `WHERE`. Soft preferences → not applied here; the planner consumes them. Owns the rules about a cache that other modules follow too: how current its data is (`data-date.ts`), which find wins ([ADR-0057](../adr/0057-found-status-source-and-tours-still-to-find.md), `record-finds.ts`), and what a moved cache loses (`moved-caches.ts`). |
| `gpx` | `POST /gpx/upload` and `/gpx/upload-zip`. Upserts caches + additional waypoints, keeps the originals, counts files for the hourly limit. | Parser lives in `packages/shared/gpx/`, and `file-reading` runs it. Per-user ownership enforced in the service, not the parser. |
| `ingest` | Machine ingestion: GPX uploads with a bearer token instead of a session ([ADR-0033](../adr/0033-machine-ingestion-api.md)). | The owner comes from the token, never from the request. The import itself is `gpx`. |
| `osm` | Landuse, parking facilities, car roads and place names from OpenStreetMap. | Read-only: one osm2pgsql pass outside the API fills the tables ([ADR-0009](../adr/0009-osm2pgsql-replaces-overpass.md), [ADR-0011](../adr/0011-osm-parking-facilities.md)). |
| `routing` | OSRM client. Legs and matrices, both with `route_legs` memoization. | All OSRM calls go through here so the cache is centralized. |
| `precompute-state` | Which caches have fresh, stale or failed precomputed walking paths. | The only place that defines "stale" ([ADR-0007](../adr/0007-precompute-walking-paths-on-upload.md)). |
| `tours` | Two-pass planning: finds clusters and plans a tour. Defers algorithm to a `TourPlannerStrategy` (DI token). | Stores no tours. Asks `saved-tours` only which caches are in a saved tour already. See [ADR-0002](../adr/0002-planner-strategy-interface.md) and [design/tour-planning.md](../design/tour-planning.md). |
| `saved-tours` | Save, list, rename, change and delete the user's tours; store each tour's map picture; give the outlines of all tours for the map; make and revoke a sharing link, and the public `GET /shared/:slug` read. | Never imports `tours`, so a change to planning can't reach it. Three modules have routes under `/tours`: this one, `tours`, and `activities` (`/tours/:tourId/activities`). No route is in two of them. See [design/auth-and-sharing.md](../design/auth-and-sharing.md) and [ADR-0022](../adr/0022-tour-sharing-link-security.md). |
| `walks` | Replans an ad-hoc walk ([ADR-0040](../adr/0040-ad-hoc-walk-planning.md)). | Stateless: nothing about the walk is stored or logged. |
| `activities` | Walks that were made: import, compare with the tour, statistics ([ADR-0044](../adr/0044-walked-activities-and-learned-statistics.md)). | Stored only with the user's consent (`privacy`). |
| `garmin` | Client and endpoint for the optional sync service that brings in walks ([ADR-0052](../adr/0052-garmin-personal-api-walk-sync.md)). | The user's key stays in that service, not here. |
| `devices` | Pairing and the device API ([design/devices.md](../design/devices.md)). | Brand-neutral: the device apps live elsewhere. |
| `route-profiles`, `landuse-profiles` | The user's saved planning settings, and the landuse preferences to choose from. | |
| `adventure-labs` | A user's own Adventure Lab sync: start it and follow its progress. | The fetching is in `sources/adventure-lab`, the work in `jobs`. |
| `freshness` | `ETag` and `304` for the tour and walk reads ([ADR-0053](../adr/0053-freshness-check-for-tour-and-walk-reads.md)). | |
| `privacy` | Policy facts, consent, export and account deletion ([ADR-0045](../adr/0045-privacy-policy-consent-and-data-deletion.md)). | `personal-data.ts` lists every user-owned table. |
| `region-requests` | Coverage map and region requests on the public page ([ADR-0054](../adr/0054-region-coverage-map-and-requests.md)). | |
| `admin` | Operator endpoints: precompute, landuse, uploads, Adventure Labs. | Admins only. |
| `health` | `GET /health`. | |
| `jobs` | BullMQ workers: `walking-precompute` and `adventure-lab-import`. | Their payload types are in `queues`. The small daily jobs of `garmin` and `region-requests` live in those modules. |
| `sources/adventure-lab` | Adventure Lab adapter (Lab2Gpx). | |
| `sources/okapi` | OpenCaching adapter — bbox queries, upserts with `source='okapi:<node>'`. (M7, not built yet) | Treat as a public source: rows are user-agnostic, no per-user RLS. |
| `sources/gc-com` | Groundspeak partner API adapter. (M8, not built yet) | Single shared partner key from env. Rate-limited, request-cached. |

`scripts` holds commands that are run by hand. It is not a module.

## Layering rule

`controller → service → repository → kysely`. PostGIS spatial fragments are written as `sql\`ST_DWithin(...)\`` inside repositories. **Controllers never touch SQL.**

## Module rule

Modules never import each other in a circle, not even for a type ([ADR-0060](../adr/0060-modules-without-circles.md)). `src/module-rule.spec.ts` fails when they do. `pnpm modules apps/api/src/<module>` prints which modules a change can reach.
