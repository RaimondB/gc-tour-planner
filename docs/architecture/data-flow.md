# Data flow — happy paths

How requests traverse the stack from the user action down to storage and back.

## Upload → render

1. User drags a GPX file → `POST /gpx/upload` (multipart).
2. API: the upload waits for the account's turn, a worker thread reads the file with the shared parser ([FR-I25](../requirements/ingest.md)), and the `gpx` service upserts `caches` + `additional_waypoints`, scoped to `req.user.id`.
3. Web refreshes everything that shows the user's caches (`cachesChanged`) → markers, the open tour and My Tours re-render. Changes to walks and tours work the same way ([which call for which change](../design/frontend.md)).

### Machine ingestion (programmatic GPX upload, FR-I14 / ADR-0033)

A trusted non-browser client — a script, a scheduled job, or a future external source adapter — can feed the same pipeline without a browser session:

1. Client → `POST /ingest/gpx` (multipart `file`) with `Authorization: Bearer <INGEST_API_KEY>`.
2. `IngestAuthGuard` resolves the token → owner (the `IngestTokenResolver` seam; env key → `INGEST_OWNER_ID` today) and the controller calls the **same** `GpxService.ingest(ownerId, …)` — identical dedup, staleness guard, upsert, and precompute as the browser path.

The client and its credentials live outside this repo; GCTP exposes only the bearer-authenticated seam (off by default).

### Walks from Garmin Connect (FR-A6 / ADR-0052)

1. User → Account → *Garmin Connect* → `PUT /garmin/connection` `{ key, lifetimeDays }` (walks consent required). The api hands the key to the **Garmin sync service** (a separate service on the internal network, outside this repo) and keeps nothing of it.
2. The service checks the key with Garmin, keeps it encrypted, and once a day (or on *Sync now*) looks for new walks and hikes.
3. For each one: service → `POST /internal/garmin/walks` (shared bearer, internal network only) → `ActivitiesService.importSynced` → same pipeline as an uploaded walk; stored on the best-matching tour, as an ad hoc tour, or ignored.
4. Withdrawing the walks consent or deleting the account queues a `forget` call to the service; a daily job reconciles the two sides.

## Filter → list

1. Sidebar updates filter state → debounced → `GET /caches?center&radiusM&types&attributes`.
2. API: `caches` repository runs `ST_DWithin` + type/attribute joins → returns rows + `clustersHint`.
3. Web sets the marker layer's GeoJSON source.

## Plan loop

1. User clicks "Plan loop" → `POST /tours/plan` with budgets + soft preferences.
2. API: `tours` service hands off to the injected `TourPlannerStrategy.plan(input)`.
3. Strategy (greedy MVP):
   1. PostGIS query for hard-filter-satisfying caches in radius.
   2. DBSCAN clusters (ε adapted to budget).
   3. Score clusters; pick top.
   4. Greedy admission → OD matrix via `routing.getMatrix` → 2-opt loop.
   5. Pick parking by `startPreference`.
4. Returns `PlanResult` → web renders polyline + parking marker + score breakdown panel.

## Auth (M6-α/β)

1. User registers/logs in → `POST /auth/register` or `POST /auth/login`. API verifies argon2id, establishes a session (Valkey-backed per [ADR-0021](../adr/0021-auth-and-session-strategy.md)) and sets an httpOnly `SameSite=Lax` session cookie + a non-httpOnly `csrf` cookie.
2. The global `JwtAuthGuard` populates `req.user` on every subsequent request from the session cookie; `@Public()` routes skip it.
3. Web `api.ts` sends `credentials: "include"` and echoes the `csrf` cookie as `X-CSRF-Token` on mutating calls; a 401 redirects to `/login`.

## Save + share tour (M6-γ/δ)

1. User clicks "Save" → `POST /tours` with the previously-returned `PlanResult`. API: the `saved-tours` module inserts into the `tours` table (full `PlanResult` in `plan` JSONB + a denormalised cache snapshot), scoped to `req.user.id`.
2. Web shows the saved tour in "My tours"; `GET /tours` lists owner-scoped summaries; reopening restores from `plan` JSONB without re-planning.
3. User clicks "Share" → `POST /tours/:id/share` mints an opaque slug (idempotent). `DELETE /tours/:id/share` revokes it.
4. Anonymous viewer hits the **public** `GET /shared/:slug` → read-only snapshot payload (no owner identity, no other tours, no owner-scoped cache reads — see [ADR-0022](../adr/0022-tour-sharing-link-security.md)). For a tour that can't be shared, such as one with a mystery or multi, step 3 answers 409 and an existing link 404 ([ADR-0022](../adr/0022-tour-sharing-link-security.md) point 8).
