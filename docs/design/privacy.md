# Privacy — policy page, consents, export, account deletion

Concrete design for [FR-P13–FR-P16](../requirements/persistence-sharing.md); the why is [ADR-0045](../adr/0045-privacy-policy-consent-and-data-deletion.md). Code: `apps/api/src/privacy/`, `packages/shared/src/privacy/`, `apps/web/src/features/privacy/`.

## 1. Policy page and version

- `/privacy` is a public client route (`PrivacyPage.tsx`). Its text describes what the software stores; the deployment's facts come from the API at runtime (`GET /privacy/policy`, public): `PRIVACY_CONTROLLER`, `PRIVACY_CONTACT` (email → `mailto:`, URL → link), `PRIVACY_HOSTING`, and the retention values `PRIVACY_LOG_RETENTION_DAYS` / `PRIVACY_BACKUP_RETENTION_DAYS` (defaults 30 / 90). The analytics paragraph appears when the build has `VITE_CF_WEB_ANALYTICS_TOKEN`. **Other services that receive personal data** — only those, but all of them (rule: a service is listed when personal data passes through it or goes to it — processing counts, not just storage) — come from the live configuration, so the policy never names a service the deployment doesn't use, nor misses one it does: the map servers the browser loads from (the user's IP address; from the style the map actually loads, `lib/map-style.ts`, shared with `MapView`: `VITE_MAP_STYLE_URL` or the fallback's tile/glyph hosts); Lab2Gpx (`services.adventureLabs`, same loader as the enrichment) for the user's Geocaching GUID — the area it also receives is not personal; Google sign-in when configured (`services.googleSignIn`); Turnstile when the build has a site key; Garmin Connect, always — every device-app exchange (the device key, the device's rough position sent with a tour-list request (FR-D2.5), the tour list, the route and cache positions of a started course) passes through it. Not listed: services that receive no personal data (OSRM, the solver, the FIT course service — run by the operator and fed only route geometry — and Lab2Gpx calls without a GUID). The device app's own storage on the device (its key, downloaded courses that stay until deleted on the device) is described under paired devices. The rough position (`X-GCTP-Near`, rounded to ~1 km) is processed, not stored: the API uses it to sort one answer, and neither nginx (logs only the headers listed below) nor the API logs it. Missing text values show as "not filled in by the operator" with a note at the top. Values live in the operator's untracked `infra/.env`.
- `PRIVACY_VERSION` (`packages/shared/src/privacy`) is the policy's date. New accounts store it in `users.privacy_version_seen` at creation. `PrivacyNotice` (mounted on the root route) shows signed-in users a one-time notice when their seen version differs; *OK* calls `POST /privacy/seen`. The e2e global setup marks it seen so the notice doesn't cover controls in other specs.
- Linked from the landing footer, login and register pages, and Account → Privacy.

## 2. Consents

`user_consents` keeps one row per grant (`withdrawn_at` set on withdrawal; a new grant inserts a new row). `ConsentPurpose` is a closed enum (`walks`). Features that store consent-based data register a purge with `ConsentPurgeRegistry.register(purpose, (userId, trx) => …)`; `DELETE /privacy/consents/:purpose` sets `withdrawn_at` and runs the purge in the same transaction. The consent prompt itself belongs to the feature (walk import, ADR-0044), which calls `POST /privacy/consents/walks`; the walks purge (`ActivitiesService`) deletes every `activities` row and every `origin = 'adhoc'` tour.

## 3. Download my data

`GET /privacy/export` returns every row of every table in `PERSONAL_DATA` (`apps/api/src/privacy/personal-data.ts`) for the user, built from a fixed list (only the user id is a parameter): `to_jsonb(row)` minus omitted columns (`users.password_hash`, `device_tokens.token_hash`, `tours.preview_image`), geography columns as GeoJSON. Child tables without a user column (`cache_attributes`, `additional_waypoints`) join through `caches`. `region_requests` has no user at all: it is matched by the account's email (`owner: { email: "email" }`, case-insensitive `citext`), exported without `withdraw_hash`, and deleted in the account-deletion transaction ([coverage.md](coverage.md)). `NOT_EXPORTED` lists FK tables deliberately left out (`device_pairings`, transient). `privacy.integration.spec.ts` asserts the list equals the schema's foreign keys to `users`, so a new user table can't be forgotten.

## 4. Delete my account

`POST /privacy/delete-account { email, password? }` (rate-limited 5/min):

1. The typed email must match (case-insensitive, trimmed) → else `400`.
2. Accounts with a password must give it → else `403` (not `401`, which the web client treats as an expired session and signs out).
3. Collect the user's GPX upload ids, `DELETE FROM users` (every user table cascades) and journal the id in `account_deletions` in the same transaction, delete the upload files on disk, delete every Valkey session of the user (`SessionService.destroyAllForUser`, a `SCAN sess:*`), clear the auth cookies.

The web client then resets like at a sign-out and removes what the browser keeps for that account (`accountDeleted` in `AuthProvider`, `removeAccountData` in `lib/local-data.ts`): its settings (`gctp:account:<id>:…`), offline tours, shared files, walk and unsent finds, and the identity itself. Other open tabs do the same (a `storage` event on `gctp:auth:deleted`), so that none stores something of it again. What belongs to another account stays, and so do a walk without an account and the device's own items. Then it goes to `/welcome`.

## 5. Retention: published = enforced

The retention values on the policy page are read from the same settings that enforce them:

| Data | Enforcement | Kept consistent by |
|---|---|---|
| Web request + error logs | nginx writes them to `/var/log/gctp` (volume `web-logs`, never backed up) instead of stdout; request lines carry only **shortened** addresses (`$gctp_peer`, `$gctp_client`: IPv4 a.b.c.0, IPv6 first three groups; the rest of `X-Forwarded-For` dropped), and of the request headers only the referer, user agent and a device app's `X-GCTP-Client` (app version and device model, FR-D1.6). `infra/web/90-gctp-log-retention.sh` (run by the nginx image's entrypoint) rotates them daily and deletes files last written `LOG_RETENTION_DAYS` ago. The error log can't shorten addresses and follows the same schedule. | compose passes `${PRIVACY_LOG_RETENTION_DAYS:-30}` to both the api (published) and the web container (enforced); `retention-consistency.spec.ts` fails CI if that wiring, the log paths, the shortened log format or the logged headers change |
| Application logs | contain no IP addresses, emails or request contents (only errors and timings) | — |
| Sessions, rate-limit counters | Valkey TTLs (hours / minutes) | — |
| Backups | operator's jobs prune with `PRIVACY_BACKUP_RETENTION_DAYS`; every copy, including snapshot windows on the backup storage | the operator's tooling checks what the api publishes (`GET /privacy/policy`) against its pruning |
| Deleted accounts in backups | `account_deletions` journal (id + time, pruned after the backup retention); the restore procedure deletes every journaled account again | integration test: deletion journals the id, old entries are pruned |

## 6. Tests

Integration (`privacy.integration.spec.ts`, PostGIS): inventory ↔ foreign keys; deletion journal + prune; published retention; export completeness, GeoJSON, no hashes, no other users' rows; consent grant/withdraw/history with the purge in-transaction; seen version; deletion refusals, then zero rows in every FK table, files and sessions removed, other users untouched; Google-only deletion. Unit: `destroyAllForUser` across scan pages; policy page with and without operator facts; error messages. E2E (`privacy.smoke.spec.ts`): policy page, withdraw on Account, download file contents, delete-account guard.
