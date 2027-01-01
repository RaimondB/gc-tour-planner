# Auth + saved tours + sharing (M6)

Concrete design for M6. _What_ lives in [../requirements/persistence-sharing.md](../requirements/persistence-sharing.md); _why_ for the session and sharing models lives in [ADR-0021](../adr/0021-auth-and-session-strategy.md) and [ADR-0022](../adr/0022-tour-sharing-link-security.md). Tables here extend [data-model.md](data-model.md); endpoint shapes feed [api-surface.md](api-surface.md); module placement is in [../architecture/backend.md](../architecture/backend.md).

## 1. Scope

Three capabilities, four shipping sub-phases (M6-α…δ): authentication (local + Google OAuth), saved tours, read-only sharing links. The `users` table already exists from the init migration; per-user isolation is already enforced in every repository via `owner_id`. M6 replaces only the request-user source — today's `DevUserMiddleware` — with a real guard. The `@CurrentUser()` decorator and `AuthUser = { id, email, displayName }` contract are unchanged.

## 2. Session strategy (the central decision — ADR-0021)

FR-P4 originally specified "JWT in httpOnly cookie". Valkey is already a load-bearing dependency ([ADR-0004](../adr/0004-valkey-over-redis.md)), which opens a second option. The cookie + CSRF + guard surface is identical either way; only the guard's verify step differs.

| | Valkey-backed sessions (recommended) | Stateless JWT in cookie |
| --- | --- | --- |
| Logout / revocation | Instant — delete the session key | Awkward — short TTL + denylist |
| "Log out everywhere" | Trivial | Needs token versioning |
| Per-request cost | One Valkey read (cheap; already in the throttling hot path) | Zero store hit — pure signature verify |
| Scale to N replicas | Fine — shared Valkey | Trivial — nothing shared |
| Secret rotation | Sessions survive | Rotating the key invalidates all sessions |
| Complexity | Session store + sliding expiry | Refresh-token rotation |

**Decision (ADR-0021): Valkey-backed sessions.** FR-P6 (logout) and FR-P7 (revocation) are materially cleaner and Valkey is already present. This supersedes FR-P4's original "JWT in cookie" wording; there is no sessions table (§8). The stateless-JWT column is retained above only as the documented alternative.

## 3. Session contents and lifetime

- **Contents.** The `sid` cookie holds an opaque random id. The Valkey key `sess:<id>` holds `sub` (user id), `email`, `displayName`, `isAdmin`, the CSRF token of the session and `iat`, the time of the sign-in. There is no refresh token, and nothing is signed: no secret is needed.
- **Lifetime (FR-P7).** The shorter of 30 days from now and 180 days from `iat`: `SESSION_IDLE_DAYS` and `SESSION_MAX_DAYS` in `packages/shared/src/privacy`, constants that the privacy page uses too ([privacy.md §5](privacy.md)). Every authenticated request renews the key with `EXPIRE` only. The session is never written back, so a request that runs beside a sign-out can't bring it back; when `EXPIRE` finds no key, the request is refused. A session older than the maximum, or without a usable `iat`, is deleted when it is read.
- **Cookies.** `sid` and `csrf` are set once, at the sign-in, for 180 days, and never renewed: the server alone decides when the session ends, and without it the cookies open nothing. If other answers set cookies, a slow one for an earlier session could replace those of a newer sign-in; the service worker finishes a request also when the page stopped waiting for it.
- **One session per browser.** Signing in, signing up and the return from Google end the session of the `sid` cookie they were sent with, after the new one exists. When that fails, the sign-in still succeeds. A refused sign-in ends nothing.
- **Ended session.** The server answers `401`; the client doesn't retry. A sign-out deletes the key at once.

## 4. CSRF

Double-submit cookie (stateless, fits the `SameSite=Lax` defense-in-depth posture): a non-httpOnly `csrf` cookie is read by the client and echoed in an `X-CSRF-Token` header; the server compares the two. Required on all state-changing methods (POST/PATCH/DELETE). Exempt: every `GET`, plus `GET /shared/:slug` and `GET /auth/me`. `SameSite=Lax` already blocks cross-site POST; the token is belt-and-suspenders (NFR-11).

Sign-in and sign-up accept only JSON: the app is created without Nest's own body parsers (`APP_OPTIONS`), and `useBodyParsers` adds JSON, and WebP for the tour picture. Any other body, such as a form, isn't read, so these routes answer `400`. File uploads are read by their own routes.

## 5. Password hashing

argon2id via the `argon2` npm package (MIT). Starting parameters: `memoryCost` ≈ 19 MiB, `timeCost` ≈ 2, `parallelism` = 1 — tuned to ~50–100 ms on target hardware (NFR-10). Chosen over bcrypt for memory-hardness. Per FR-P5: min 10 chars, reject common/breached passwords, no composition rules, accept ≥ 128.

## 6. Google OAuth

Authorization-code flow, shipped in M6-α.

- Redirect URIs are configured per environment generically — no real hostnames in the repo (CLAUDE.md hard rule). The web origin and callback path come from env (`OAUTH_GOOGLE_CLIENT_ID`, `OAUTH_GOOGLE_CLIENT_SECRET`, `OAUTH_GOOGLE_REDIRECT_URI`).
- **It finishes in the browser that started it.** `GET /auth/google` makes a random `state` (32 bytes), sends it along to Google and keeps it in the `google_state` cookie: httpOnly, `SameSite=Lax`, for 10 minutes, with the `Secure` and domain settings of the session cookie. The callback compares the two (constant-time) before it asks Google anything, and removes the cookie once they match. A second start replaces the cookie, so of two tabs the newest one works. The cookie belongs to the site where the sign-in started: that has to be the site of `OAUTH_GOOGLE_REDIRECT_URI`, or one that shares `AUTH_COOKIE_DOMAIN` with it.
- **When it isn't completed** (no match, cancelled at Google, no usable answer from Google within 10 seconds, no account to sign in to, an error of our own), the callback redirects to `/login?google=failed` on the site of `OAUTH_POST_LOGIN_REDIRECT` (`signInFailedUrl`). Nobody is signed in by it, and an existing session stays. Refusals are logged as a warning and other errors as an error, without the code or the `state`.
- **Account linking by verified email:** if the Google profile's verified email matches an existing `users.email`, the sign-in links to that account; otherwise it creates an OAuth-only user (`password_hash IS NULL` — already supported by the schema). The first such sign-in to an account whose address wasn't confirmed resets its earlier sign-in methods (§6a).
- **One place creates sessions,** for Google, login and registration alike: `AuthService.establish`. It gives a session only for an account that exists.
- **No Google access/refresh tokens are persisted** (NFR-10, and the "no third-party creds in DB" hard rule). We keep project identity only.
- Library: prefer the lightweight `openid-client` + `jose` route over full `passport` to minimise surface; `passport-google-oauth20` (MIT) is the fallback. License-vet whichever lands and record it in [../LICENSING.md](../LICENSING.md). **M6-α shipped with neither** — the flow is implemented directly with `jose` (verify Google's `id_token` against its JWKS) + native `fetch` for the token exchange, the most minimal GPLv3-compatible surface. No access/refresh tokens are stored.

### 6a. The first Google sign-in (FR-P5b)

`users.email_confirmed` says whether Google has confirmed the address. New Google accounts start with `TRUE`, password registrations with `FALSE`; migration `1790700000000` set it for the accounts without a password. `AuthService.oauthLogin` signs in to a confirmed account as is. For an unconfirmed one it first does, in this order, because other requests may run at the same moment:

1. remove the password (only while the address is unconfirmed; if another sign-in just confirmed it, go straight to the session),
2. `SessionService.destroyAllForUser`,
3. the resets in `AccountResetRegistry`: the devices module, which imports auth and so can't be imported by it, registers `DevicesRepository.disconnectAll` there (approved pairings are deleted, then tokens revoked),
4. remember in Valkey that the user is to be told (`ResetNoticeService`, `reset-notice:<user id>`, 30 days),
5. set `email_confirmed` only `WHERE password_hash IS NULL`. No row: a password was set in the meantime, so back to 1, at most three rounds, then the sign-in is refused,
6. create the new session.

Caches, tours, walks and the share links of tours are kept; the message asks the user to check the tours and links.

A failure on the way gives no session and leaves the address unconfirmed, so the next Google sign-in starts again at 1. An account that a registration creates between the lookup and the insert takes the same steps.

Requests that started earlier don't undo it:

- **Login and registration** read the user again after creating their session. If the password hash changed, the session is deleted; the answer is the usual `401 Invalid credentials` or `409 Email already registered`.
- **`POST /auth/password`** checks after hashing that its session still exists, and writes only while the stored hash (null counts too) and `email_confirmed` are what it read. Otherwise `409`.
- **`POST /devices/approve`** locks the user's row, checks that its session still exists, then writes. `disconnectAll` takes the same lock after the sessions have ended, so an approval is either dropped by it or refused with `401`.

The callback then redirects to `OAUTH_POST_LOGIN_REDIRECT` and, when step 4's entry exists, adds `google_linked=1` to its query (`postLoginUrl`). The entry is deleted only after the session was created, so when that fails the next Google sign-in still tells. Deleting the account deletes the entry too. `GoogleLinkedNotice`, on the root route, reads the marker when the app loads, removes it from the address, and shows signed-in users what was reset, in a live region that is filled after the page has loaded, so that screen readers announce it. *Close* and Escape close it and move the focus to the page's main part. One Escape closes one thing: a dialog, menu or drawing mode that is open goes first, the message last. It holds the privacy notice back until then. A redirect that never arrives, or a reload before reading, loses the message.

Tests: `apps/api/test/integration/google-sign-in.integration.spec.ts` (over HTTP, real Postgres and Valkey), `apps/web/e2e/google-linked-notice.spec.ts`.

## 7. Guard swap + public-endpoint inventory

`DevUserMiddleware` → a global `JwtAuthGuard`. Everything is authenticated by default; `@Public()` exempts only the routes in the table below. The dev/e2e bypass stays behind `AUTH_DEV_BYPASS=1`, hard-refused under `NODE_ENV=production` (mirroring the existing middleware's production throw), so local dev can attribute requests to a seeded user without a login round-trip. The guard looks for a session first, with the bypass too: a valid one is used, CSRF check included, and only without one (none, or ended) the request is the dev user's. Playwright e2e relies on that to give each test an account of its own (`apps/web/e2e/account.ts`). After a sign-out with the bypass on, the app is the dev user's again.

This table is a **normative security contract**: adding a `@Public()` route requires updating it (and [FR-P11](../requirements/persistence-sharing.md)) in the same PR, and an integration test asserts the live `@Public()` set matches it.

| Public route | Why public | Guardrails |
| --- | --- | --- |
| `POST /auth/register` | Can't be logged in to sign up | Rate-limited per **real client IP** + email (FR-P9); **Turnstile captcha when configured** (§7c); JSON only (§4); generic errors; password rules (FR-P5) |
| `POST /auth/login` | Establishes the session | Rate-limited; JSON only (§4); argon2 verify; generic "invalid credentials" |
| `GET /auth/google`, `GET /auth/google/callback` | OAuth entry + provider return | Finishes only in the browser that started it (§6); link only by verified email; the first sign-in to an existing account resets its earlier sign-in methods (§6a); no Google tokens stored |
| `GET /shared/:slug` | Anonymous read-only shared tour (FR-P3) | Snapshot only; no owner identity / other tours; read-only; revocable |
| `/health` | Liveness probe | No data |
| `GET /privacy/policy` | The privacy policy is read before signing up (FR-P13, [privacy.md](privacy.md)) | Deployment facts + retention values only; no user data |
| `POST /device/v1/pair`, `POST /device/v1/token` | A device pairs before it has any credential (FR-D1, RFC 8628 — [devices.md](devices.md)) | Rate-limited; `pair` only creates an unapproved code; `token` answers only the holder of a 256-bit device code, once |
| `GET /coverage` | The coverage map on the public landing page (FR-R1, FR-R3 — [coverage.md](coverage.md)) | Rate-limited (60/min); outlines + per-hexagon counts only, never an email, circle or position |
| `POST /region-requests` | Anyone may ask for a region, without an account (FR-R2) | Turnstile when configured (§7c); 5 attempts/hour per real client IP; radius 5–50 km (zod + DB check); ≤ 3 live requests per email; returns only the withdraw token |
| `DELETE /region-requests/:token` | Withdraw without an account (FR-R2.4) | Rate-limited (10/min); 256-bit token stored as SHA-256; `204` whether or not it matched |

**Explicitly NOT public** (require a valid session): `GET /auth/me`, `POST /auth/logout`, and `POST`/`DELETE /tours/:id/share` (share _management_ stays owner-auth; only the `GET /shared/:slug` _read_ is public). Every other endpoint requires auth (FR-P12).

### 7d. Machine-authenticated routes (FR-I14, ADR-0033)

A second class of credential exists for **headless source adapters**: a bearer token, not a session cookie. The route `POST /ingest/gpx` is marked `@MachineAuth()` — the global `JwtAuthGuard` steps aside (no session lookup, **no CSRF**: a bearer in `Authorization` is not an ambient credential) and a route-level `IngestAuthGuard` resolves the token to an owner. These routes are deliberately **not** `@Public()` (they _are_ authenticated), so they carry their own normative inventory, the sibling of the public table above:

| Machine-auth route | Credential | Owner | Guardrails |
| --- | --- | --- | --- |
| `POST /ingest/gpx` | `Authorization: Bearer <INGEST_API_KEY>` | the token's actor (`INGEST_OWNER_ID`), never request-supplied | Disabled by default (`INGEST_API_ENABLED`); constant-time key compare; reuses the GPX dedup/staleness/owner-isolation path; CSRF-exempt by design |
| `GET /device/v1/tours`, `GET /device/v1/tours/:id/course.fit`, `GET /device/v1/tours/:id/caches.gpx`, `GET /device/v1/tours/:id/places`, `POST /device/v1/walks/sync` | `Authorization: Bearer <device token>` (FR-D1 pairing) | the token's user (`device_tokens.user_id`) | `DeviceAuthGuard`: SHA-256 lookup of an active token carrying the route's scope (`device:tours:read` for the reads, `device:walks:sync` for the sync; a missing scope is `403`, not `401`); revocable per device; owner-scoped ([devices.md](devices.md)) |
| `POST /internal/garmin/walks` | `Authorization: Bearer <GARMIN_SYNC_TOKEN>` (shared with the Garmin sync service) | `userId` in the body — the service is trusted to name the user whose key produced the walk; GCTP still requires that user to exist and hold the walks consent | `GarminSyncGuard`: `404` while `GARMIN_SYNC_URL`/`GARMIN_SYNC_TOKEN` are unset; constant-time compare; nginx refuses `/api/internal/` from outside; body zod-checked, ≤ 4 MB; FR-A6, [activities.md](activities.md#garmin-sync-service) |

The live `@MachineAuth()` set is asserted against this inventory by `apps/api/src/ingest/machine-auth-inventory.spec.ts` (and `public-inventory.spec.ts` confirms the route is **not** in the no-auth set). The ingest credential is a single env key → single owner; the guard resolves token → owner through the `IngestTokenResolver` seam so a future DB-backed per-user PAT store (hash, never the token) supersedes it without changing the adapter contract. The device tokens (FR-D1) are the first such per-user store: hashed, scoped, revocable per device.

### 7a. Admin role (FR-P12)

`/admin/*` and the destructive `POST /tours/walking-graph/purge-bogus` require the **admin role**, not merely a session. The `users.is_admin` column (added by `1779700000000_users_is_admin.sql`, default `FALSE`) is captured into the session at login and carried on `AuthUser.isAdmin`; an `AdminGuard` (a route guard layered after the global `JwtAuthGuard`) returns 403 for non-admins and **fails closed** (a legacy session with no `isAdmin` field is treated as non-admin). No user is an admin until an operator promotes one: `UPDATE users SET is_admin = TRUE WHERE email = '<operator>'`.

The **bull-board** queue dashboard (`/admin/queues`) is mounted as raw Express middleware *outside* Nest's routing, so the global guard never runs for it. A dedicated `requireAdminSession` middleware (mirroring `AdminGuard`) authenticates the session and requires `isAdmin` before the dashboard router — closing what was an unauthenticated admin surface.

### 7b. Rate-limit client-IP keying (FR-P9)

The per-IP throttle on the credential endpoints keys on the **real client IP**, resolved behind the reverse proxy:

- Express `trust proxy` is set (env `TRUST_PROXY`, default `1` = the immediate nginx hop) so `req.ip` is the client, not nginx's socket address. nginx appends the true peer to `X-Forwarded-For`, so an inbound spoofed `X-Forwarded-For` cannot win.
- The throttler's `getTracker` prefers Cloudflare's `CF-Connecting-IP` (env `TRUST_CF_CONNECTING_IP`, default on) **while the CF tunnel is the only ingress** — CF sets it and clients can't forge it. Once the origin is directly reachable (tunnel removed), set `TRUST_CF_CONNECTING_IP=0` so the spoofable header is ignored and keying falls back to `trust proxy`/`req.ip`.

Without this the throttle keyed on nginx's socket IP — collapsing every client into a single shared bucket.

### 7c. Registration captcha (FR-P5, Gate 1.4)

`POST /auth/register` is and stays `@Public()` (you can't be logged in to sign up), but once Cloudflare Access is removed it becomes internet-facing. Rate limits alone don't stop scripted mass-registration — the per-email cap is trivially defeated with `user+1@`, `user+2@`… aliases. A **Cloudflare Turnstile** human-verification challenge closes that gap ([ADR-0023](../adr/0023-staged-cloudflare-access-tunnel-removal.md) Gate 1.4).

- **Server (`TurnstileService`, `apps/api/src/auth/turnstile.service.ts`).** When `TURNSTILE_SECRET` is set, the controller verifies the client's token against Cloudflare's `siteverify` endpoint (passing the real client IP as `remoteip`) **before** creating the account. A missing token → 400; a failed challenge → 403; an unreachable `siteverify` → 503 (**fail closed** — never wave a registration through).
- **Client (`TurnstileWidget`, `apps/web`).** When the build-time `VITE_TURNSTILE_SITE_KEY` is set, the register form (and the region request on the landing page, FR-R2) renders the Turnstile widget, keeps the submit button disabled until it's solved, and sends the token in the `turnstileToken` body field. The widget loads from Cloudflare (no bundled/managed asset, so no GPLv3 concern) and is remounted to re-challenge after a failed submit (tokens are single-use).
- **Disabled by default.** With no secret configured the check is a no-op, so dev / local / Playwright e2e keep open registration. The operator **MUST** configure both env vars before removing Cloudflare Access. The site key is public by design (it ships in the static bundle); only the secret is sensitive and stays out of the repo.
- `RegisterInput` is unchanged — the captcha token rides alongside the account fields and is stripped by the zod parse; verification is a controller concern, not part of the account-data contract.

## 8. Tours persistence schema & migration

The `tours` table is designed in [data-model.md](data-model.md). M6-γ adds the migration (`packages/db/migrations/1779730000000_tours.sql`, one change per file — the timestamp follows the last applied migration so it doesn't run out of order) creating it as specified, **plus a `plan JSONB NOT NULL` column** holding [`StoredPlan`](../../packages/shared/src/tours/stored-plan.ts) — the full `PlanResult` **plus** a denormalised cache snapshot (`{ id, code, type, name, location }` per ordered cache) — for a re-render-without-replan round-trip (FR-P1) and so the public shared view (M6-δ) never reads owner-scoped cache tables (ADR-0022). The typed columns (`total_meters`, `total_seconds`, `score_breakdown`, `cache_ids`, `geom`) are **derived server-side from the `PlanResult`** and back listing/sorting and spatial queries. The `UNIQUE` constraint on `share_slug` already provides the slug-lookup index; `tours_owner_idx` backs the per-user list. Kysely types are hand-maintained in `packages/db/src/schema.ts` (per [../sdlc/migrations.md](../sdlc/migrations.md)).

There is **no** sessions table — sessions live in Valkey (ADR-0021). (The stateless-JWT-with-denylist alternative, not adopted, would have been the only variant needing one.)

## 9. Sharing-link slug

16-char base32 derived from `crypto.randomBytes(10)` (~80 bits) — opaque, non-sequential, carrying no owner or tour-id information. On the rare unique-constraint collision, retry generation. Revoke nulls the column; re-share mints a fresh slug, so old links stay dead (FR-P3.4, ADR-0022).

## 10. Public read-only endpoint (`GET /shared/:slug`)

Returns a `SharedTour` DTO assembled **only** from the snapshot denormalised into the tour's `plan` JSONB at save time. Totals only — **no `scoreBreakdown`** and no other soft-preference internals (ADR-0022 #4):

```ts
type SharedTour = {
  name: string;
  totalMeters: number;
  totalSeconds: number;
  // no scoreBreakdown — stripped from the public payload (ADR-0022 #4)
  geom: GeoJsonLineString; // the routed polyline
  // Vertex ranges of the polyline with no mapped way, drawn dotted (ADR-0051).
  // Ranges only — still no per-leg detail.
  offPath?: [number, number][];
  parking: GeoJsonPoint | null;
  caches: Array<{
    // snapshot, not a live owner-scoped read
    id: number;
    code: string;
    type: string;
    name: string;
    location: GeoJsonPoint;
  }>;
};
```

It exposes **no** owner id/email/display name, **no** other tours, **no** score breakdown, and performs **no** owner-scoped cache reads — the cache list is denormalised into the tour's `plan` JSONB at save time, so the public view neither leaks the live caches table nor breaks when a cache is later deleted (ADR-0022). The endpoint is not rate-limited: the ~80-bit slug is unguessable. Its answers carry `Cache-Control: private, no-store`.

A tour with a cache whose location is part of the game (`locationIsPartOfGame` in [`@gctp/shared/caches`](../../packages/shared/src/caches/index.ts)), or with a cache missing from its snapshot, can't be shared: `POST /tours/:id/share` answers 409, also for a tour that already has a link, and `GET /shared/:slug` answers 404 for as long as the tour has such a cache (ADR-0022 point 8). Both check the snapshot.

## 11. API surface additions

| Method + path | Auth | CSRF | Notes |
| --- | --- | --- | --- |
| `POST /auth/register` | public | — | Self-service (FR-P5); Turnstile token in body when configured (§7c) |
| `POST /auth/login` | public | — | Sets session + `csrf` cookies |
| `POST /auth/logout` | session | yes | Clears cookies (+ deletes Valkey session) |
| `POST /auth/password` | session | yes | Set/change own password (FR-P5a). Current password required + verified only when one already exists; OAuth-only accounts set their first without it. Per-email rate-limited. `409` when the account's sign-in changed meanwhile (§6a). |
| `GET /auth/me` | session | — | Backs the web auth context |
| `GET /auth/google` → `GET /auth/google/callback` | public | — | OAuth (FR-P4.3). Returns to the app, with `google_linked=1` after a reset (§6a), or to `/login?google=failed` when it isn't completed (§6) |
| `POST /tours` | session | yes | Save a `PlanResult` (FR-P1) |
| `GET /tours` | session | — | Owner-scoped summaries (FR-P2) |
| `GET /tours/:id` | session | — | Full detail; cross-tenant → 404 |
| `PATCH /tours/:id` | session | yes | Rename |
| `PUT /tours/:id` | session | yes | Overwrite route + snapshot in place (FR-P2.4); keeps `created_at`, share slug; drops the map snapshot |
| `DELETE /tours/:id` | session | yes | Delete (revokes any share) |
| `PUT /tours/:id/preview` | session | yes | Store the WebP map snapshot (FR-W4); owner-scoped, ≤512 KB |
| `GET /tours/:id/preview` | session | — | Read the snapshot; cross-tenant/none → 404 (FR-W4) |
| `POST /tours/:id/share` | session | yes | Mint slug (idempotent); `409` for a tour that can't be shared (§10) |
| `DELETE /tours/:id/share` | session | yes | Revoke (old URL 404s) |
| `GET /shared/:slug` | public | — | Read-only snapshot (FR-P3, §10) |
| `POST /ingest/gpx` | machine (bearer) | n/a | Headless source-adapter GPX push (FR-I14, §7d); owner is the token actor; CSRF-exempt |
| `POST /internal/garmin/walks` | machine (bearer) | n/a | Walk pushed by the Garmin sync service (FR-A6); internal network only; CSRF-exempt |

Shared zod schemas in `packages/shared`: `RegisterInput`, `LoginInput`, `SetPasswordInput`, `AuthUser`, `SaveTourInput`, `SavedTourSummary`, `SavedTourDetail`, `SharedTour`. The detailed bodies are recorded in [api-surface.md](api-surface.md).

## 12. Frontend integration

- **Router (first in the app):** TanStack Router pairs with the existing TanStack Query and is fully typed. Today's whole `App.tsx` becomes the protected `/` route; public routes are `/welcome` (marketing landing), `/login`, `/register`, and `/shared/:slug`.
- **Auth context:** an `AuthProvider` exposing `useAuth()`, backed by a `GET /auth/me` query; protected routes redirect to `/login` when unauthenticated.
- **`api.ts`:** add `credentials: "include"`; read the `csrf` cookie and send it as `X-CSRF-Token` on mutating calls; a central interceptor maps 401 → redirect to `/login`.
- **Shared view:** the public `/shared/:slug` route renders a stripped-down read-only map reusing `MapView`/`TourLayer` (route + parking + numbered stops) with no edit/save affordances. It does **not** use the owner-scoped `CachesLayer` — the cache markers come from the snapshot via `TourLayer`'s numbered stops, so the anonymous view never issues an owner-scoped `/caches` query.
- **Out of scope for M6:** forgot-password and email verification (need email-sending infra) — deferred.

**M6-β implementation note.** The auth frontend shipped as described, with these specifics:

- **Router (code-based, not file-based).** `apps/web/src/router.tsx` builds the tree with `createRootRouteWithContext<{ auth }>()` + `createRoute`, avoiding the file-route generator/Vite plugin. Routes: `/` (protected, renders today's `App`), `/welcome` (public landing), `/login`, `/register`, `/tours`/`/account` (protected), and the public `/shared/$slug` (M6-δ — **no `beforeLoad` guard**, renders the standalone `SharedTourPage`).
- **Guard.** The `/` route's `beforeLoad` throws `redirect({ to: "/welcome" })` when `context.auth.isAuthenticated` is false — anonymous visitors land on the public marketing page (`features/landing/LandingPage.tsx`), which carries the Sign in / Create account CTAs into `/login` and `/register`. `AppRouter.tsx` holds the router back behind a "Loading…" splash until the initial `/auth/me` probe resolves, so the guard never sees a transient anonymous state and flashes `/welcome` for an already-signed-in user. The router context's `auth` is injected per-render via `<RouterProvider context={{ auth }}>`.
- **Auth context.** `AuthProvider` (`features/auth/AuthProvider.tsx`) exposes `useAuth()` backed by a `GET /auth/me` React Query (`["auth","me"]`, `retry: false` — a `null`/logged-out answer is valid, not an error). Client state belongs to the signed-in account and is reset when the account changes (FR-P6). Every answer about who is signed in — `login`, `register`, `logout`, a 401 on another call, `/auth/me` — goes through `settle`. A change in another tab goes through `followLastUser`: it takes over the last user from storage (`gctp:auth:last-user`, on its `storage` event, when a page returns from the back/forward cache, and when `/auth/me` fails), and then the server is asked again. An answer that was asked for before such a change is not used but asked for again. Both change the account only with `workAs`, which compares account ids. When the account differs, it does this before the new one becomes visible: unmount the pages (`status` is `pending` again), start a new account epoch (`lib/account-epoch.ts`), cancel and **remove** the queries (`invalidateQueries()` would only mark them stale) and pending mutations, and clear the offline copies (`clearAccountCopies`). `api.ts` drops every answer asked for in an older epoch. A first answer of "nobody" does the same, so nothing older is left. Only then does it name the new account to the storage module (`setCurrentAccount`): stored data is kept under the account's id and read only for the account that is signed in ([frontend.md](frontend.md)). The planner's settings stay after a sign-out, each account with its own. A failed `/auth/me` is not an answer: when nobody changed the last user it changes nothing, so it signs nobody out; on a cold start the last signed-in user's own data is opened. A stored answer of the service worker counts as no answer: it opens the page, and then `/auth/me/` (never stored) is asked. Without an answer the check is repeated after 5 s, then less and less often, at most once a minute and only while the page is visible ([ADR-0029](../adr/0029-frontend-offline-resilience-caching-and-state.md)). `AppRouter.tsx` shows the pages again only after the route guards ran for the new account. When the server says that the session is over and someone was signed in, `sessionOver` is set, in the other tabs too (`gctp:auth:session-over`): `"share"` when a shared file was lost with it, else `"ended"`. `signedOutPage` in `router.tsx`, which every protected page asks where a signed-out visitor goes, then leads to `/login?share=again` or `/login?session=ended`, and the sign-in page shows the message that belongs to it. Leaving the sign-in page clears it. A sign-out doesn't set it, nor does a call that is refused during one. `logout` waits 15 seconds for an answer (`withAnswerLimit`) and throws when the sign-out didn't work; `useSignOut` (`features/auth/use-sign-out.ts`) turns that into the texts of FR-P6. If only the answer got lost, the next try gets a 401, which counts as signed out.
- **`api.ts` wiring.** Every request sends `credentials: "include"`; state-changing methods echo the readable `csrf` cookie in the `X-CSRF-Token` header (double-submit, §4). A module-level `setUnauthorizedHandler` registers the central 401 interceptor (the session has ended, see above); `/auth/*` endpoints opt out so an anonymous `/auth/me` or bad-credentials `/auth/login` surfaces to the caller instead of bouncing.
- **OAuth entry** is a plain `<a href="/api/auth/google">` (a full navigation, not `fetch`) on both pages, so the browser follows the provider redirect chain.
- **UAT.** The `AUTH_DEV_BYPASS` line is removed from `infra/docker-compose.yml` now that real sign-in exists; local dev + Playwright e2e still default the bypass via `scripts/dev.sh`.
- **Testing.** Client login-flow logic (CSRF header, `credentials`, the 401 interceptor's auth-path opt-out, `fetchMe` null-on-401) is covered by `apps/web/src/lib/api.auth.test.ts`; a `@testing-library/react` component test (`features/auth/LoginPage.test.tsx`) drives the real login UI (success → redirect, bad-credentials → generic error) against a mocked `fetch` so `ApiError`/zod stay genuine. Both run under jsdom. The repo's defensive `undici@6` override (no production consumer — see `pnpm why undici`) is incompatible with jsdom 29's `undici@^7`, so a **scoped** `"jsdom>undici"` override gives jsdom a current secure `undici@7` while leaving the global pin untouched.
