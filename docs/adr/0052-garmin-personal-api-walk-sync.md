# ADR-0052 — Import walks automatically from Garmin Connect, with the user's key in a separate custodian service

- **Status:** Proposed
- **Date:** 2026-12-14
- **Deciders:** Raimond Brookman (owner)
- **Related:** [FR-A6](../requirements/activities.md), [ADR-0044](0044-walked-activities-and-learned-statistics.md) (walked activities), [ADR-0045](0045-privacy-policy-consent-and-data-deletion.md) (consent, deletion), [ADR-0021](0021-auth-and-session-strategy.md) (no third-party credentials in the database — amended here), [ADR-0043](0043-garmin-companion-app.md) (Garmin partner APIs)

## Context

Importing a walk (ADR-0044) means exporting a GPX from the Garmin Connect website after each walk and uploading it. The phone app cannot export. Owners of Garmin watches want their walks to arrive by themselves.

Garmin's ways in:

- **Activity API** (Connect Developer Program, push): needs partner approval. Applications were closed for most of 2026, and approval is uncertain (ADR-0043).
- **Personal API** (since October 2026): any Garmin Connect user creates a **personal API key** on the Garmin Connect website (Settings → Personal API Key; lifetime 30, 90, 180 or 365 days; shown once; deletable at any time). There is no approval step. A program exchanges the key for a 24-hour bearer token and reads the user's own data. It is pull-only, and there are no refresh tokens. Garmin: it is meant for "individuals who want to build personal applications using their own Garmin data" and "not intended for commercial applications serving multiple end users".

A spike on 2026-12-14 with the owner's key:

- `POST /personalapitoken-service/personal-api/personal-api-key/token` with `Authorization: ApiKey <key>` returns a JWT valid 24 h. Its scopes are `CONNECT_READ` and `PERSONAL_API_{FITNESS,WELLNESS,NUTRITION,USER}_READ`: **the key reads all of the user's Garmin data, health data included** (sleep, heart rate variability, weight, food logs, menstrual cycle), not just activities. Scopes cannot be narrowed when the key is created.
- `GET /activitylist-service/activities/search/activities?startDate&endDate&start&limit` lists activities with their type (`walking`, `hiking`, …), start time and distance.
- `GET /activity-service/activity/{id}/details?maxPolylineSize=…` returns the track as points with latitude, longitude and timestamp, about every 5 s. That is the same input as a GPX track, so **no FIT decoding is needed**.
- The token step worked both from a home connection and from a datacenter-hosted deployment. Developers reported that since 2026-12-04 Garmin refuses tokens to some cloud and VPN addresses; Garmin has not explained this.

The hard rule "no third-party API credentials in the database" (ADR-0021, NFR-10) was written for credentials GCTP would hold for itself or receive in an OAuth flow (Google tokens, the GC.com partner key). A personal key is different: the user creates it, it reads only that user's data, it is read-only, it expires, and the user can delete it at Garmin at any time. But a server job can only use it if GCTP keeps it — and because it reads health data, a leaked key exposes far more than GCTP itself stores.

## Decision

### 1. Each user connects with their own Personal API key

On the Account page, a **Garmin Connect** section explains how to create a key (linking to Garmin's key page) and takes the key plus the lifetime chosen at Garmin. The key is checked at once (token exchange); one that fails is refused and not stored. GCTP holds no Garmin credential of its own. Each key reads only its owner's data for the owner's own use, which matches Garmin's stated intent for the Personal API; GCTP is non-commercial.

### 2. Keys live in a separate custodian service; they go in and never come out

A small service, **`garmin-keys`** (`apps/garmin-keys`, GPL like the rest), is the only place that holds keys, and the only code that talks to Garmin. It is the compartment:

- **Own storage.** Its own Postgres database (`garmin_keys`, same server) and role. The api's role has no rights on it, and `garmin-keys`'s role has none on the api's database. One table: `connections (user_id, key_ciphertext, expires_at, created_at, last_error)`.
- **Own encryption key.** Keys are encrypted with AES-256-GCM under `GARMIN_KEY_ENCRYPTION_KEY`, an env value that only this container gets. The api never has it.
- **Write-only for keys, narrow for data.** Its internal HTTP interface (on the compose network only, never routed by nginx; authenticated by a shared `GARMIN_KEYS_TOKEN`) is:
  - `PUT /connections/:userId` `{ key, lifetimeDays }` — check the key against Garmin, store it, return the state;
  - `GET /connections/:userId` — the state only (connected, expires on, last problem, expired);
  - `DELETE /connections/:userId`;
  - `GET /connections/:userId/walks?since=` — walks and hikes since a date: Garmin id, type, name, start, and the track points.

  No endpoint returns a key or a token, and none reads anything but walking and hiking activities.
- **Bearer tokens** are cached in Valkey under its own ACL user and key prefix, with a TTL ending an hour before the token expires; they are never written to a database.

So the api's compromise — the larger attack surface — can, while it lasts, fetch the walking tracks GCTP stores anyway; it cannot read the keys, nor anyone's health data. A leaked database backup holds only ciphertext; the encryption key is not in it.

The api passes a key through once, in memory, on connect (the browser posts it to the api like any form); it is never logged or stored there.

The hard rule in CLAUDE.md, NFR-10 and ADR-0021 is amended to: *no third-party credentials in the api's database. The only exception is a user-supplied, read-only, user-revocable key for reading that user's own data, held encrypted by a separate custodian service whose database and encryption key the api cannot reach, and never returned or logged.* Google tokens and the GC.com partner key are unaffected.

Without the `garmin-keys` service configured, the feature is off and the Account page says so; manual GPX import always works.

### 3. The api's job fetches new walks through the custodian

All walk logic stays in the api. A BullMQ queue `garmin-walk-sync` gets a scheduler job every 30 minutes that enqueues one job per connected user (the api keeps `garmin_sync_state (user_id, synced_through, last_sync_at, last_error)`, which holds no secret). *Sync now* on the Account page enqueues one at once. Per user:

1. Ask `garmin-keys` for walks since `synced_through` minus 7 days (watches can upload late). A key that was deleted or has expired is marked *expired* by the custodian; the job stops for that user until a new key is entered.
2. Skip what has been seen: imported walks carry the Garmin activity id (`activities.source = 'garmin'`, `external_id`, unique per owner), and ignored ones are kept for 30 days in `garmin_seen_activities`.
3. Put each new walk's points through ADR-0044's pipeline unchanged (clean, thin, visits, stops, moving speed).
4. Tour: the best match when at least 50 % of the walk follows it; otherwise a new **ad hoc** tour if the walk visited at least one of the user's caches; otherwise the walk is **ignored**. Outcomes follow the user's syncs, as for any walk.
5. Advance `synced_through`.

On connecting, the first sync reads the last 30 days. Garmin errors (`5xx`, timeouts) are retried with backoff and shown as *last problem* on the Account page. One user costs one token request a day, one search per run and one details request per new walk.

A walk imported this way is an ordinary walk: shown, edited, moved to another tour or deleted like an uploaded one. A deleted Garmin walk is not imported again (its id stays in `garmin_seen_activities`).

### 4. Consent, deletion and privacy

Connecting needs the **walks** consent (ADR-0045): the key exists only to import walks. The two databases can't share a transaction or a foreign key, so deletion crosses the boundary explicitly:

- withdrawing the walks consent, *Disconnect* and account deletion call `DELETE /connections/:userId` after their own transaction; a failed call is retried by a queued job;
- `garmin-keys` checks daily with the api (`GET /internal/garmin-users`, same shared token) and deletes connections of users who no longer exist or lack the consent.

*Disconnect* keeps imported walks. A reminder in the app appears 7 days before the key expires.

The privacy policy names Garmin Connect: GCTP's server uses your key to read your activity list (type, start time, distance) and the tracks of walks and hikes; nothing else is read; other activity types are not stored. The data export includes the connection's state (from `garmin-keys`, without the key), `garmin_sync_state` and `garmin_seen_activities`. `PRIVACY_VERSION` is bumped.

## Alternatives considered

- **Key encrypted in the api's own database** (the first draft of this ADR): simplest, and protects backups. But the api holds both the ciphertext and the encryption key, so any api compromise yields every key — and with them every user's health data.
- **A general-purpose vault (OpenBao, MPL-2.0; HashiCorp Vault is under BUSL since 2023 and fails our licence rules) with its transit engine:** keeps the master key out of the api and audits each decryption. But the api still has to decrypt keys to call Garmin, so an api compromise still yields them; and a vault must be unsealed after every restart, backed up and upgraded — a lot to run for one kind of secret.
- **Garmin Activity API (push):** the right tool for a service with many users, and it would make the key unnecessary, but it needs partner approval. Keep applying; if approved, it replaces this ADR.
- **Strava as a bridge:** a second account and OAuth tokens to keep, for no gain over Garmin's own key.
- **Recording in the GCTP watch app (ADR-0044 stage 4):** imports only walks started in the GCTP app. Still useful, and complementary.
- **Unofficial Garmin Connect login libraries:** need the user's Garmin password and break Garmin's terms. Rejected.
- **Keep the key in the browser and sync only while GCTP is open:** walks would arrive only when the app is open, and the key would sit in browser storage.

## Consequences

- Walks recorded on a Garmin device arrive in GCTP within about half an hour, without exporting anything.
- GCTP keeps a credential for the first time, in a compartment that the api, its database and the backups cannot open. The hard-rule amendment must stay narrow: it does not cover OAuth tokens or keys GCTP would use for itself.
- One more service and database to run (CLAUDE.md: "a modular monolith + workers" — this is a deliberate exception, for the key alone). It is small: no walk logic, one table.
- Deletion crosses two databases, so it is retried and reconciled daily instead of atomic.
- Garmin may restrict the Personal API at any time: tokens refused to server addresses, rate limits, or a change in terms. The sync then shows the problem on the Account page, and GPX import still works.
- Users renew their key at least once a year; the reminder and the *expired* state make that visible.
