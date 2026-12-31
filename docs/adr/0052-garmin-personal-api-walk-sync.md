# ADR-0052 — Import walks automatically from Garmin Connect through a separate sync service

- **Status:** Proposed
- **Date:** 2026-12-14
- **Deciders:** Raimond Brookman (owner)
- **Related:** [FR-A6](../requirements/activities.md), [ADR-0044](0044-walked-activities-and-learned-statistics.md) (walked activities), [ADR-0045](0045-privacy-policy-consent-and-data-deletion.md) (consent, deletion), [ADR-0021](0021-auth-and-session-strategy.md) (no third-party credentials in the database), [ADR-0033](0033-machine-ingestion-api.md) (machine-authenticated internal routes), [ADR-0043](0043-garmin-companion-app.md) (Garmin partner APIs)

## Context

Importing a walk (ADR-0044) means exporting a GPX from the Garmin Connect website after each walk and uploading it. The phone app cannot export. Owners of Garmin watches want their walks to arrive by themselves.

Garmin's ways in:

- **Activity API** (Connect Developer Program, push): needs partner approval. Applications were closed for most of 2026, and approval is uncertain (ADR-0043).
- **Personal API** (since October 2026): any Garmin Connect user creates a **personal API key** on the Garmin Connect website (lifetime 30, 90, 180 or 365 days; shown once; deletable at any time). No approval step. A program trades the key for a short-lived token and reads the user's own data; it is pull-only. Garmin means it for "individuals who want to build personal applications using their own Garmin data", "not intended for commercial applications serving multiple end users".

A spike with the owner's key (2026-12-14) showed that the activity list and each activity's track (timestamped positions, about every 5 s) can be read, from a home connection and from a datacenter. It also showed that **a key reads all of the user's Garmin data, health data included**, and its scope cannot be narrowed.

So a server job can import walks only if something keeps the key, and a leaked key exposes far more than GCTP itself stores. The hard rule "no third-party API credentials in the database" (ADR-0021, NFR-10) exists for this kind of risk.

## Decision

### 1. Each user connects with their own Personal API key

On the Account page, a **Garmin Connect** section explains how to create a key (linking to Garmin's key page) and takes the key plus the lifetime chosen at Garmin. The key is checked at once; one Garmin refuses is not kept. GCTP holds no Garmin credential of its own. Each key reads only its owner's data for the owner's own use, which matches Garmin's stated intent; GCTP is non-commercial.

### 2. A separate Garmin sync service keeps the key and does the fetching; GCTP never stores it

A small service **outside this repository**, run next to GCTP on the deployment's internal network, is the only place that holds keys and the only code that talks to Garmin. GCTP hands it the key **once**, when the user connects; after that the service polls Garmin by itself and **pushes** each new walk to GCTP. Keys go in and never come out: no route of the service returns a key, a token or Garmin data, it asks only for walks, hikes and rides, and it keeps keys encrypted under a key of its own, in a database of its own that GCTP cannot reach.

The api passes the key through in memory once (the browser posts it like any form). It is never logged or stored in GCTP. **GCTP's database therefore holds no third-party credential, and the hard rule stands unchanged.**

The service is kept out of this repository with its design notes, because they describe a third party's API beyond its public documentation and how keys are protected; this ADR records only the decision and the contract. Without a service configured (`GARMIN_SYNC_URL` and `GARMIN_SYNC_TOKEN` unset), the feature is off: the Account page doesn't show it, and GPX import works as always.

### 3. The contract between them

Both directions are authenticated with one shared bearer token (`GARMIN_SYNC_TOKEN`, at least 32 characters) and run on the internal network only.

- **GCTP → service:** connect (key + lifetime; returns the state, or *key rejected*), the state of one connection (connected, expires on, expired, last problem, last sync, walks imported), disconnect, *sync now*, the user's data for the export, and the list of users holding a key.
- **Service → GCTP:** `POST /internal/garmin/walks` — one walk: user id, Garmin activity id, name and the recorded fixes `[time, lng, lat]`. A `@MachineAuth()` route like `/ingest` (ADR-0033); nginx refuses `/api/internal/` from outside, and without the shared token the route answers 404. GCTP answers *imported* or *ignored*; 403 (no walks consent) or 404 (unknown user) tells the service to forget that user.

The shapes are zod schemas in `@gctp/shared/garmin`; the routes are in [design/activities.md](../design/activities.md#garmin-sync-service).

### 4. All walk logic stays in GCTP

The service decides only *which* activities are new walks, hikes or rides (geocaching rounds by bike count too, owner 2026-12-14; indoor rides have no track and are left out; the sport goes with the walk) — once a day, on *Sync now*, and when a paired watch reports a finished activity (FR-D3, [ADR-0043 §9](0043-garmin-companion-app.md); then again over the next ~15 minutes while the phone uploads it) (owner decision 2026-12-14: a daily run is enough when *Sync now* is at hand); on connecting, the last 90 days; later runs re-read 30 days back, because devices upload late (a handheld synced by cable showed up two weeks after the walk). GCTP decides what happens to each pushed walk:

1. Its fixes go through ADR-0044's pipeline unchanged (clean, thin, visits, stops, moving speed).
2. Only geocaching walks: one that visited no cache the user hadn't found before it is **ignored** (not stored) — Garmin keeps stub recordings of a few seconds, walks that only follow a tour's streets, and everyday walks that pause at old finds.
3. One walk per outing: walks overlapping in time by at least half of the shorter are recordings of the same outing (two devices, or a GPX uploaded before). The **best recording** is kept: a name starting with "GC" first (the owner names the walks they mean after the tour), then one with heart rate (a worn watch rather than a handheld; the Personal API doesn't name the device, and in the owner's data heart rate separated them every time), then the longer. A better recording arriving later replaces the stored one; [its own route decides which tour it joins](../design/activities.md#garmin-sync-service) (an ad hoc tour is remade from its walks with the better one: name, route, caches); a walk the user uploaded is never replaced. Seen on UAT: without these rules one outing showed as "walked 3×".
4. Tour: the planned tour at least 50 % of the walk follows; else an ad hoc tour of the **same day** whose route the walk touches — the recording was stopped and started again, and the tour is remade from both as one outing; otherwise a new **ad hoc** tour, but only after a real search — a cache found since the walk began, or a stop of 2 minutes at a cache still to find (owner, 2026-12-14). An ad hoc tour is one outing, so a walk on another day never joins it, however much of its route it shares (seen in the bulk test: walks of 2026 joined ad hoc tours of 2025). *Walked N×* counts days, not recordings.
5. The walk is stored with `source = 'garmin'` and the Garmin activity id in `external_id`, unique per owner: a walk pushed twice is ignored the second time. When the user deletes a synced walk, or its tour, GCTP keeps the id (`dismissed_walks`) and never imports it again — the service's own memory of handled activities lapses and is lost on reconnecting.

Outcomes follow the user's syncs, as for any walk. A walk imported this way is an ordinary walk: shown, edited, moved or deleted like an uploaded one.

### 5. Consent, deletion and privacy

Connecting needs the **walks** consent (ADR-0045); the key exists only to import walks. GCTP and the service share no transaction, so deletion crosses the boundary explicitly:

- withdrawing the walks consent and deleting the account ask the service to forget the user after GCTP's own transaction, through a queued job retried with backoff (`garmin-housekeeping`); *Disconnect* asks it directly;
- a daily reconcile job asks the service which users hold a key and has it forget those who no longer exist or lack the consent;
- the service itself forgets a user when GCTP answers 403 or 404 to a pushed walk.

*Disconnect* keeps imported walks. The Account page reminds the user 7 days before the key expires.

The privacy policy names Garmin Connect and the sync service: what is read (the list of walks, hikes and rides, and the whole recording of each new one, which can include heart rate), what is kept where, and that the key is held only by the service. The data export includes what the service keeps about the user (state, and the Garmin activity ids it has seen) without the key. `PRIVACY_VERSION` is bumped.

## Alternatives considered

- **Key encrypted in the api's own database:** simplest, protects backups. But the api holds both ciphertext and encryption key, so any api compromise yields every key, and with them every user's health data. It would also break the hard rule.
- **A custodian that only stores keys, with the api polling through it:** keeps the key out of the api, but the api still runs the Garmin schedule and keeps sync state, and the custodian must still call Garmin with the key. Pushing walks puts all Garmin handling in one place and leaves GCTP one small route.
- **A general-purpose vault (OpenBao, MPL-2.0; HashiCorp Vault is BUSL and fails our licence rules):** the api would still have to decrypt keys to call Garmin, and a vault must be unsealed, backed up and upgraded — a lot to run for one kind of secret.
- **Garmin Activity API (push):** right for a service with many users and needs no key, but needs partner approval. Keep applying; if approved, it replaces this ADR.
- **Recording in the GCTP watch app (ADR-0044 stage 4):** imports only walks started in the GCTP app. Complementary.
- **Unofficial Garmin Connect login libraries:** need the user's Garmin password and break Garmin's terms. Rejected.
- **Keep the key in the browser and sync only while GCTP is open:** walks would arrive only when the app is open, and the key would sit in browser storage.

## Consequences

- Walks recorded on a Garmin device arrive in GCTP within a day, at once with *Sync now*, or minutes after the activity when the GCTP watch app is installed (FR-D3), without exporting anything.
- GCTP's database and backups hold no Garmin credential; a compromise of the api can, while it lasts, hand keys to the service but not read them back.
- One more service to run, outside this repository (CLAUDE.md: "a modular monolith + workers" — a deliberate exception, for the key alone). A deployment without it simply lacks the feature.
- Deletion crosses two databases, so it is retried and reconciled daily instead of atomic.
- Garmin may restrict the Personal API at any time (tokens refused to server addresses, rate limits, changed terms). The Account page then shows the problem, and GPX import still works.
- Users renew their key at least once a year; the reminder and the *expired* state make that visible.
