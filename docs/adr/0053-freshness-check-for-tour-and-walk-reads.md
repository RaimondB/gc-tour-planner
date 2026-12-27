# ADR-0053 — Freshness check for the user's tour and walk reads

- **Status:** Accepted
- **Date:** 2026-12-14
- **Deciders:** Raimond Brookman (owner)
- **Related:** [ADR-0028](0028-pwa-installability-offline-and-native-share.md) (API caching in the service worker), [ADR-0029](0029-frontend-offline-resilience-caching-and-state.md), [ADR-0044](0044-walked-activities-and-learned-statistics.md), [ADR-0052](0052-garmin-personal-api-walk-sync.md)

## Context

The service worker answered the saved-tour reads stale-while-revalidate
(ADR-0028): every read got the previous response. After a deploy the tour
list lacked a new field ("walked 0×" until a refresh); after a Garmin sync,
delete or rename it showed the state before. That was fixed by making these
reads network-first — but then every page that opens fetches the full list,
the walks with their tracks and the outing counts again, even when nothing
changed. The owner asked for a freshness check on each page open that only
fetches data when there is something new.

## Decision

The user's tour and walk reads carry an **ETag that is the user's data
version**, and answer `304 Not Modified` — before the read is built — when
the client already has it.

1. **Data version** (`FreshnessRepository.version`): per user, one query of
   aggregates over their own rows — tours and walks: row count (deletes) and
   `max(updated_at)`; finds: count, latest `found_at` (a walk's outcomes
   follow them) and how many were marked by hand (an official find that takes
   one over changes only its source); caches: count, latest data date
   (outcomes leave "not synced yet" with it), when an import last wrote one
   (an older file can archive a cache without moving the latest data date)
   and how many are probably archived; and the user's choice of which finds
   count. `tours.updated_at` and `activities.updated_at` (migration
   `1790100000004`) are set by a trigger on every UPDATE, with
   `clock_timestamp()`, so no write path can forget them.
2. **Tag:** a hash of the API's boot id, the user and that version, sent as a
   weak ETag with `Cache-Control: private, no-cache`. The boot id makes every
   deploy a change, so new fields reach the client at once.
3. **304:** `FreshnessInterceptor` (on `GET /tours`, `/tours/footprints`,
   `/tours/:id`, `/tours/:tourId/activities`, `/activities/outings`,
   `/activities/:id`) computes the tag after the auth guard and, when
   `req.fresh` (the request's `If-None-Match` matches, no `no-cache`),
   returns nothing so Express sends the 304. Otherwise the handler runs.
4. **Client:** nothing to change. `no-cache` + ETag make the browser keep
   the body and ask `If-None-Match` on every fetch — the page's, and the
   service worker's network-first fetch — and hand the kept body back on a
   304. Offline, the service worker's cached copy answers as before.

## Consequences

- An unchanged page open costs one small query and an empty 304 instead of
  the full read and its transfer (walk tracks are the largest).
- The version is per user, not per resource: any change makes every one of
  these reads fetch once. Changes are rare compared with page opens, and one
  version keeps the check simple and hard to get wrong.
- A change the version doesn't see would leave a read stale until the next
  change or deploy. Anything new that a tour or walk read shows must feed the
  version (`freshness.repository.ts`); the integration test lists what does.
