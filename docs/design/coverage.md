# Region coverage and region requests (FR-R1–R4)

Requirements: [requirements/coverage.md](../requirements/coverage.md). Decision record: [ADR-0054](../adr/0054-region-coverage-map-and-requests.md). Code: `apps/api/src/region-requests/`, `apps/web/src/features/landing/` (`CoverageMap`, `RegionRequestForm`, `WithdrawRegionRequestPage`), `apps/web/src/features/admin/AdminRegionRequestsPanel.tsx`, shared schemas in `packages/shared/src/region-requests`.

## 1. Coverage outlines

**Fetch (`infra/osrm/prep.sh`, `osm-prep` service).** On every run, before the PBF fast path:

1. Remove `coverage/*.poly` of regions no longer in `OSRM_REGION(S)`.
2. Download `https://download.geofabrik.de/<region>.poly` for each configured region that has none (a failed download is a warning; routing setup goes on).
3. Download Geofabrik's `index-v1-nogeom.json` as `coverage/geofabrik-index.json` when an outline was fetched or the index is missing.
4. A region cut from a larger extract (`<parent>/<name>=r<id>`, [ADR-0055](../adr/0055-osrm-mmap-and-clipped-regions.md)) has no Geofabrik outline: its boundary relation (kept in `clips/` at the cut) is exported with `osmium export --geometry-types=polygon --add-unique-id=type_id` to `coverage/<parent>/<name>.geojson`, again whenever the boundary is newer.

Files land in the OSRM data volume (`/data/coverage/europe/netherlands.poly`, …), which the api mounts read-only at `/osrm-meta`.

**Load (api).** `RegionRequestsService.loadCoverage(COVERAGE_DIR)` (default `/osrm-meta/coverage`) runs at boot and in the daily job:

- Read every `*.poly` and `*.geojson` below the directory (recursively; the region is its relative path without the extension): `.poly` with `parsePoly` (`poly.ts`: rings, `!` holes, rings closed); `.geojson` with `parseOutlineGeoJson` (`geojson-outline.ts`: the polygons of the relation's area — id `a<2 × id + 1>` — not those of closed member ways). A missing directory logs a warning and leaves the table as it is.
- Name each region from the index (the entry whose `urls.poly` ends in `<region>/<leaf>.poly`, `region-names.ts`), else from the boundary relation's `name:en` or `name` (clipped regions), else `regionName(region)` (last path part, title-cased).
- `replaceCoverage` in one transaction: upsert each region as `ST_Multi(ST_CollectionExtract(ST_MakeValid(geom), 3))::geography` and delete regions not in the list.

## 2. Requests

`POST /region-requests` (`RegionRequestInput`: `email` ≤ 254, `consent: true`, `lat`, `lon`, `radiusKm` 5–50, `turnstileToken?`):

1. Zod → `400`; Turnstile (`TurnstileService.verify`, fails closed when configured) → `403`. The IP throttle (5/hour) counts every attempt, failed ones too.
2. `circleCoverage(lat, lon, radius)`: the circle is `ST_Buffer(point::geography, r)`; `covers` = `ST_Covers(union of coverage, circle)` → `422`; `fraction` = covered area / circle area, kept as `covered_at_request`.
3. `insert` in a transaction holding `pg_advisory_xact_lock(hashtext(lower(email)))`: delete the email's requests whose circle overlaps the new one (`ST_DWithin(center, point, radius_m + r)`), then refuse when the email still has 3 (`409`), else insert with `withdraw_hash = sha256(token)`, the current `PRIVACY_VERSION` as `consent_version`.
4. → `201 { withdrawToken }` (32 random bytes, base64url, 43 chars). The client shows `/region-requests/withdraw/<token>`.

`DELETE /region-requests/:token` → `204` whether or not the token matched (nothing to learn by guessing).

## 3. Public demand

`GET /coverage` → `{ regions: [{ region, name, geometry }], demand: [{ h3, count, boundary }] }`, `Cache-Control: public, max-age=300`:

- `regions`: `ST_SimplifyPreserveTopology(geom, 0.002)` as GeoJSON (5 decimals).
- `demand`: per H3 res-4 cell, the number of distinct lower-cased emails whose circle touches it (`circleCells`: a 32-point circle → `polygonToCells`, plus the centre's cell). Cells whose centre is covered are left out. `boundary` = `cellToBoundary(h3, true)` closed, so the web app needs no H3 library. Bands on the map: 1, 2–4, 5+.

## 4. Operator view and retention

Admin only (`AdminGuard`, `/admin/region-requests`):

- `GET` → `{ total, emails, top: [{ h3, count, lat, lon }] (20), ready }`.
- `GET ready.csv` → `id,email,lat,lon,diameter_km,covered_pct,requested` for requests whose circle is now ≥ 90 % covered and more than 1 point above `covered_at_request` (a request that starts inside coverage is ready only once coverage grew).
- `POST notified { ids }` (1–1000 UUIDs) → `{ deleted }`: after the operator emailed them.

The BullMQ queue `region-requests` runs job `purge` every 24 h (job scheduler upserted at boot): reload the outlines, delete requests older than `RETENTION_MONTHS` (24). The privacy page shows the same constant.

**Privacy.** `region_requests` has no FK to `users`; `PERSONAL_DATA` lists it with `owner: { email: "email" }`, so the data download includes the requests made with the account's email (without `withdraw_hash`), and account deletion deletes them in the same transaction.

## 5. Web

`LandingPage` mounts `CoverageMap` lazily (`React.lazy` once the section is within 400 px of the viewport). `CoverageMap` uses `MapView` (OSM attribution) with layers below the app's own: coverage fill/outline (green), demand hexagons (orange by band, `useHexOverlay`), the request circle (blue, dashed) and its centre; it fits the coverage once. A map click sets the centre. `RegionRequestForm` shows the server's answer for `422`/`409`/`429`/`403`/`400`; on success it refetches `GET /coverage` bypassing the HTTP cache so the new demand shows.
