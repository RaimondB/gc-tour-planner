# ADR-0045 — Privacy policy, consent and data deletion

- **Status:** Accepted (2026-12-09)
- **Date:** 2026-12-09
- **Deciders:** Raimond Brookman (owner)
- **Requirements:** [FR-P13–FR-P16](../requirements/persistence-sharing.md), [FR-A5](../requirements/activities.md)
- **Related:** [ADR-0021](0021-auth-and-session-strategy.md) (sessions), [ADR-0037](0037-location-awareness-and-follow-mode.md) (location privacy), [ADR-0043](0043-garmin-companion-app.md) (device tokens), [ADR-0044](0044-walked-activities-and-learned-statistics.md) (stored walks — needs this first)

## Context

GCTP already stores personal data, and has no privacy policy, no consent records and no way for a user to remove their account:

- **Account:** email, display name, password hash (argon2id) if the account has a password (the Google account id is not stored), the optional Geocaching account GUID, an admin flag.
- **What the user uploads and makes:** Pocket Query caches and finds (owner-scoped rows), the uploaded GPX files, saved tours (including start and parking positions), route and landuse profiles, paired devices (name, last use; the token only as a hash).
- **Operational:** session and CSRF cookies; sessions and rate-limit counters (keyed by IP address) in Valkey with short expiry; web server and edge access logs (IP address, path, time).
- **Production analytics:** cookieless page analytics when the operator enables it.
- **Coming with ADR-0044:** walks — timestamped position tracks, a location history.

Users in the EU are covered by the GDPR: they must be told what is stored, why and for how long; walks need a legal basis the user controls (consent); users have the right to access, export and erase their data and to withdraw consent.

This repository is public and deployment-agnostic: the operator's identity, contact address and providers must not be written into it.

## Decision

### 1. A privacy policy page, versioned, with deployment details from configuration

A public page **`/privacy`** (a client route, no API), linked from the landing page footer, the register and login pages, the Account page and every consent prompt. Its content describes the software's data handling generically:

- each kind of data above, **why** it is kept (purpose) and on what basis — the account and what the user uploads to provide the service (contract); security logs and rate limits (legitimate interest); stored walks (**consent**);
- **retention:** account data until the account is deleted; sessions end after 30 days without use and after 6 months at most; rate-limit counters expire within hours or days; access logs for a period the operator states;
- **outside services that receive personal data, and what,** listed from the deployment's configuration: map tile servers (the user's IP address), Lab2Gpx (the user's Geocaching GUID, for Adventure Lab progress), Google sign-in, Cloudflare Turnstile, Garmin Connect (all device-app traffic passes through it) — a service is listed when personal data passes through or goes to it, processing in transit included; services that never see anything identifying are not;
- **sharing:** nothing beyond those; a shared tour link exposes only that tour's snapshot (ADR-0022); positions used for "near me" and ad-hoc walk replans are never stored (ADR-0037);
- **cookies:** only the session and CSRF cookies and, during a Google sign-in, one with a random code for at most 10 minutes (strictly necessary);
- **the user's rights:** see and download their data, delete their account, withdraw consent, complain to the supervisory authority — and where each is done in the app.

Operator-specific facts — controller name, contact address, hosting provider — and the **log and backup retention** come from **deployment configuration** (the api's environment, served to the page by the public `GET /privacy/policy`; set by the operator outside the repository). Unset text → the page says these details are missing, and the operator's deploy tooling refuses to deploy without them. The policy has a **version** (its date) in code; a change in purposes or data bumps it.

### 2. Consent where consent is the basis — explicit, recorded, withdrawable

- **Registration** shows a link to the policy and records which version the user was shown (`users.privacy_version_seen`). Core account data rests on the contract, so this is information, not a consent checkbox. When the version changes, signed-in users see a one-time notice linking to what changed.
- **Purposes that need consent** (first: storing walks, ADR-0044) each get a separate, explicit opt-in: a plain summary of what is stored, why and who sees it, an unticked box and a confirm button. Consent is recorded per purpose in **`user_consents`** (user, purpose, policy version, granted at, withdrawn at) — one row per grant, so the history is kept.
- **Withdrawing** (Account → Privacy) takes effect at once: the purpose's data is deleted (all walks) and the feature asks for consent again before it stores anything.

### 3. Removal and access

- **Per item:** walks, tours, uploads, devices and profiles can each be deleted where they are shown (most already can).
- **Delete my account** (Account → Privacy): confirmed by typing the account email and, for password accounts, the password. Deletes the user row — every user-owned table already cascades — plus the stored GPX upload files on disk, revokes all sessions and device tokens, and signs out. An integration test enumerates every table referencing `users` and asserts nothing of the user remains.
- **Download my data** (Account → Privacy): one JSON file with everything stored for the user (account fields without the password hash, caches and finds they uploaded, tours, profiles, devices without token hashes, consent history, walks — walks also as GPX). GDPR right of access and portability.

### 4. Retention is published from the values that enforce it

A policy that promises a retention nobody enforces is worse than none. Each retention value has **one setting** that both the policy page shows and the mechanism uses:

- **Request logs** (default 30 days): the web server logs only shortened IP addresses (IPv4 `a.b.c.0`, IPv6 first three groups), to daily files that the web container itself deletes after `PRIVACY_LOG_RETENTION_DAYS` — independent of the host. The error log (which nginx can't shorten) follows the same schedule.
- **Backups** (default 90 days): the operator's backup jobs prune every copy with `PRIVACY_BACKUP_RETENTION_DAYS`, counting any snapshot window of the backup storage, and check the value the api publishes.
- **Restores:** deleting an account journals its id (`account_deletions`, kept as long as backups); a restore deletes every journaled account again, so an older backup can't bring a deleted account back.
- A CI test fails if the published and the enforcing settings stop being the same variable.

### 5. Operational hygiene stays as it is, and is now written down

Request bodies and positions are never logged (ADR-0037, ADR-0040); sessions and counters expire; the policy states it.

## Consequences

**Good**
- Users know what GCTP keeps and can see, take and remove it; consent-based features have a clear, recorded basis.
- The public software stays deployment-neutral; each operator fills in their own details.
- ADR-0044's walk storage can ship on a sound basis.

**Costs and risks**
- The policy text must stay true as features change: features that store new kinds of data update `/privacy` and its version in the same PR (added to the PR checklist).
- Account deletion is irreversible; the confirmation and a clear warning guard against accidents. Backups the operator keeps age out by their own retention, which the policy must state.
- The policy is not legal advice; the operator remains responsible for the details they configure.

## Alternatives considered

- **A static policy committed with the operator's details:** puts deployment specifics into the public repository (not allowed) and breaks for other operators.
- **One global consent checkbox at registration:** consent must be specific and freely given; bundling walks into account creation would make it neither.
- **Soft-delete accounts:** keeps personal data after the user asked for erasure; nothing in GCTP needs it.
