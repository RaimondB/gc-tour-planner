# ADR-0045 — Privacy policy, consent and data deletion

- **Status:** Accepted (2026-12-09)
- **Date:** 2026-12-09
- **Deciders:** Raimond Brookman (owner)
- **Requirements:** [FR-P13–FR-P16](../requirements/persistence-sharing.md), [FR-A5](../requirements/activities.md)
- **Related:** [ADR-0021](0021-auth-and-session-strategy.md) (sessions), [ADR-0037](0037-location-awareness-and-follow-mode.md) (location privacy), [ADR-0043](0043-garmin-companion-app.md) (device tokens), [ADR-0044](0044-walked-activities-and-learned-statistics.md) (stored walks — needs this first)

## Context

GCTP already stores personal data, and has no privacy policy, no consent records and no way for a user to remove their account:

- **Account:** email, display name, password hash (argon2id) or the Google account id, the optional Geocaching account GUID, an admin flag.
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
- **retention:** account data until the account is deleted; sessions and rate-limit counters expire within hours/days; access logs for a period the operator states;
- **sharing:** none; a shared tour link exposes only that tour's snapshot (ADR-0022); positions used for "near me" and ad-hoc walk replans are never stored (ADR-0037);
- **cookies:** only the session and CSRF cookies (strictly necessary);
- **the user's rights:** see and download their data, delete their account, withdraw consent, complain to the supervisory authority — and where each is done in the app.

Operator-specific facts — controller name, contact address, hosting and edge provider, analytics provider, log retention — come from **deployment configuration** (build-time `VITE_PRIVACY_*` values set by the operator outside the repository). Unset → the page says these details are missing, and the operator must set them before opening registration. The policy has a **version** (its date) in code; a change in purposes or data bumps it.

### 2. Consent where consent is the basis — explicit, recorded, withdrawable

- **Registration** shows a link to the policy and records which version the user was shown (`users.privacy_version_seen`). Core account data rests on the contract, so this is information, not a consent checkbox. When the version changes, signed-in users see a one-time notice linking to what changed.
- **Purposes that need consent** (first: storing walks, ADR-0044) each get a separate, explicit opt-in: a plain summary of what is stored, why and who sees it, an unticked box and a confirm button. Consent is recorded per purpose in **`user_consents`** (user, purpose, policy version, granted at, withdrawn at) — one row per grant, so the history is kept.
- **Withdrawing** (Account → Privacy) takes effect at once: the purpose's data is deleted (all walks) and the feature asks for consent again before it stores anything.

### 3. Removal and access

- **Per item:** walks, tours, uploads, devices and profiles can each be deleted where they are shown (most already can).
- **Delete my account** (Account → Privacy): confirmed by typing the account email and, for password accounts, the password. Deletes the user row — every user-owned table already cascades — plus the stored GPX upload files on disk, revokes all sessions and device tokens, and signs out. An integration test enumerates every table referencing `users` and asserts nothing of the user remains.
- **Download my data** (Account → Privacy): one JSON file with everything stored for the user (account fields without the password hash, caches and finds they uploaded, tours, profiles, devices without token hashes, consent history, walks — walks also as GPX). GDPR right of access and portability.

### 4. Operational hygiene stays as it is, and is now written down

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
