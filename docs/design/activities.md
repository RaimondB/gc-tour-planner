# Walked activities — import, statistics, walks in Saved tours

Design for [FR-A1–FR-A5](../requirements/activities.md), decided in [ADR-0044](../adr/0044-walked-activities-and-learned-statistics.md). User-facing name: **walks**; code, tables and API: **activities** (the `walks` module is the ad-hoc walk replan, [walk-planning.md](walk-planning.md)).

Stage 1 (this document): GPX import, stored walks, statistics, the walk on the map and in Saved tours. Later stages: FIT via the private service (stage 2), profile suggestions (stage 3, FR-A4), recording on the device (stage 4).

## Pipeline

```
GPX file ──► parseGpxTrack ──► cleanTrack ──► thinTrack ──► points [[tOffsetS, lng, lat], …]
                                                               │
            caches of the user within 40 m of the track ───────┤  (ActivitiesRepository.cachesNear)
                                                               ▼
                                                     computeTrackStats
                                                     visits · stops · moving speed · totals
```

All of it is pure and lives in `packages/shared/src/activities` (`track.ts`, `stats.ts`), so the API computes and the web can recompute (plan-vs-walked per leg) with the same code. Unit tests use synthetic tracks only — a real walk is personal location data and never enters the repository.

| Step | Rule (`TRACK_RULES`, `VISIT_RULES`, `STOP_RULES`) |
| --- | --- |
| Parse | Every `<trk>/<trkseg>/<trkpt>` with a `<time>`, sorted by time; segments join into one walk; `<rte>` and `<wpt>` are ignored (a plan, not a walk). Fewer than two timed points → `400` with a hint ("export the activity, not a course"). |
| Clean | A point reached faster than **8 m/s** from both neighbours is a spike and is dropped; at the ends a too-fast first/last hop drops the end point (receiver warm-up drift). Duplicate timestamps keep the first. |
| Thin | Keep a point when **≥ 5 s** passed or it moved **≥ 10 m** since the last kept one; first and last always kept. A 1 Hz walk shrinks ~5×; standing still keeps a point every 5 s, so visit times stay exact. Idempotent. |
| Visits | Per cache of the user near the track: runs of points within **40 m**, runs < **5 min** apart merged; the longest merged stay is the visit (a loop that passes a cache again later doesn't stretch it). Inside < **30 s** → `passed` (walked past). |
| Stops | A run of points staying within **15 m** of where it began for **≥ 60 s** (under 0.5 m/s on average — GPS jitter makes hop-by-hop speeds useless for standing still). |
| Moving speed | Hops inside a visit (not passed) or a stop are left out; the rest is cut into **~1 km** windows; the median window speed, in km/h. No full window: the moving average once ≥ 300 m was walked; else null. |
| Stop time | Time in stops outside cache visits (a stop at a cache is search time). |
| Plan vs walked | `compareLegs`: for each planned cache→cache leg whose two caches were both visited in that order, the track walked from leaving the first to reaching the second. |

`STATS_VERSION` (1) is stored with every walk's stats; a later engine can recompute old walks from their stored points.

## Matching a walk to a tour

`matchTours` samples ≤ 200 points evenly from the track and, per tour of the user, counts the share within **50 m** of the tour's route (`ST_DWithin` on `tours.geom`); tours with no point near are left out, the best five are returned. The import dialog preselects the tour the user opened it from, else the best match when ≥ 50 % of the walk follows it, else "a new ad hoc tour". There is no date rule: a tour is often saved (or re-saved) after it was walked.

**Ad hoc tour** (no tour chosen): a `StoredPlan` built from the walk — `polyline` = the thinned track, `orderedCacheIds` = the caches visited (not passed) in visit order with their snapshot, `parking` = the start (`type: "user"`), `legs: []`, totals from the walk, `placeLabel` = the place most of the walk is in or around, by the same rule as a planned tour ([ADR-0036](../adr/0036-osm-place-names.md); no label when the lookup fails, never a failed import); named after the track's name or the place, plus the date; `tours.origin = 'adhoc'`. The tour and the walk are inserted in one transaction.

## Storage

`activities` (migration `1790000000001`): owner, `tour_id` (cascade with the tour), start/end, `source` (`gpx`, `garmin` — FR-A6; `fit`, `device` later), `external_id` (the Garmin activity id for `garmin`; unique per owner and source, migration `1790100000000`), name, `points` JSONB (thinned track), `geom` LineString, `stats` JSONB (`ActivityStats`: totals, moving speed, stop time, visits with `foundBefore` and the user's hand-set `userOutcome`, if any). The uploaded file is not kept. `tours.origin` (`1790000000000`) marks ad hoc tours. See [data-model.md](data-model.md).

Privacy ([ADR-0045](../adr/0045-privacy-policy-consent-and-data-deletion.md)): storing needs the `walks` consent (`POST /activities` → `403 { code: "walks_consent_required" }` without it; the preview stores nothing and needs none). `ActivitiesService` registers the `walks` purge: withdrawing deletes every walk **and every ad hoc tour** in the withdraw transaction. `activities` is listed in `personal-data.ts` (export, account deletion). Track positions and request bodies are never logged.

## Outcomes

A visit's outcome is not asked at import; it follows the user's later syncs (owner decision, 2026-12-13). Stored per visit: `passed`, `foundBefore` (the user had found the cache before the walk started) and `userOutcome` (hand-set, else `null`). `resolveVisitOutcome` (`packages/shared/src/activities`) resolves it on every read against the cache's current state — the user's find time (`cache_finds.found_at`) and the date of its data (`COALESCE(source_exported_at, last_seen_at)`):

1. hand-set → that (`outcomeBy: "user"`);
2. passed (< 30 s within 40 m) → *skipped*;
3. not found before, found at or after the walk's start → *found*;
4. the cache's data is newer than the walk's end (a sync after the walk shows no find) → *DNF* after a stop of at least `SEARCH_STOP_S` (2 min, the same "searched" as for ad hoc tours in the Garmin import) at a cache not found before; *skipped* after a shorter stop or when found before (owner decision, 2026-12-14: a long stop at a cache still unfound was a search, not a skip);
5. else → *pending* ("not synced yet").

**Which visits count (owner decision, 2026-12-20).** A walk counts the caches on its tour's plan (`tours.cache_ids`) and any other cache only once it resolves to *found* (`countsForTour`): an extra find counts, a cache off the plan that the track merely passed or stopped near is no visit, skip or DNF — it is left out of the walk's visits, the outing counts and the map popups. All detected visits stay stored; the filter runs on read (`ActivitiesService.resolveSummaries`), so a later find, or moving the walk to a tour that plans the cache, brings a visit back. An ad hoc tour's plan is the caches it visited, so it counts those. The import dialog's preview still lists every cache near the track, marking those off the chosen tour "not in this tour: counts only if found".

GCTP reads finds only (the "found" marker of a pocket query or Adventure Lab export); it does not read the logs a pocket query carries, so a DNF is inferred from the stop as above, and the user can always correct it by hand. Since outcomes are resolved on read, no job revisits walks after a sync.

## Garmin sync service

Automatic import from Garmin Connect (FR-A6, [ADR-0052](../adr/0052-garmin-personal-api-walk-sync.md)). A separate service, outside this repository, keeps each user's Garmin Personal API key and pushes new walks and hikes to GCTP; GCTP never stores the key. It is on when the api has `GARMIN_SYNC_URL` (the service's internal base URL) and `GARMIN_SYNC_TOKEN` (a shared secret, ≥ 32 characters); otherwise `GET /garmin/connection` answers `available: false` and nothing else runs. Shapes: `@gctp/shared/garmin`.

**GCTP → service** (`HttpGarminSync`, `Authorization: Bearer <GARMIN_SYNC_TOKEN>`; 30 s timeout, 120 s for a sync; every answer zod-checked):

| Route | Body → answer |
| --- | --- |
| `PUT /connections/:userId` | `{ key, lifetimeDays }` → `SyncStatus`; `422 { code: "key_rejected" }` when Garmin refuses the key. The service starts the first sync (the last 90 days) by itself |
| `GET /connections/:userId` | → `SyncStatus` (`connected`, `expiresAt`, `expired`, `problem`, `lastSyncAt`, `importedWalks`) — never the key |
| `DELETE /connections/:userId` | → `204`; idempotent. Deletes the key and what the service keeps about the user |
| `POST /connections/:userId/sync` | → `SyncResult { imported, ignored, problem }`; `404 { code: "not_connected" }` |
| `GET /connections/:userId/export` | → `SyncExport { status, seen: [{ garminId, imported, seenAt }] }` |
| `GET /connections` | → `KeyHolders { userIds }` (daily reconcile) |

`problem` is `key_rejected`, `key_expired` or `garmin_unavailable`. Errors map to the browser as `422` (key rejected), `404` (not connected), `502` (Garmin unavailable) or `503 { code: "sync_unavailable" }` (service down).

**Service → GCTP:** `POST /internal/garmin/walks`, `PushedWalk { userId, garminId, name, heartRate, sport: "walking" | "cycling", fixes: [[epochMs, lng, lat]] }` (2–50 000 fixes, JSON ≤ 4 MB) → `200 { result: "imported" | "ignored", replaced: [garminId] }`; `403` no walks consent, `404` unknown user — the service then forgets that user. `@MachineAuth()` + `GarminSyncGuard` (constant-time compare of the SHA-256 of the bearer; `404` while the feature is off, `401` on a wrong token). nginx answers `404` for `/api/internal/` from outside.

**Importing a pushed walk** (`ActivitiesService.importSynced`): `trackFromFixes` turns the fixes into the same `ParsedTrack` a GPX gives (sort, drop impossible fixes, clean, thin), then the pipeline above runs unchanged. It is `ignored` (nothing stored) unless it visited (not passed) a cache the user hadn't found before the walk started — Garmin keeps stub recordings of a few seconds, walks that merely follow a tour's streets, and everyday walks that pause at old finds (seen on UAT: a daily walk near home became an ad hoc tour "walked 5×"). **One walk per outing:** stored walks overlapping it in time by at least half of the shorter one (`overlappingWalks`) are recordings of the same outing — a second device, or a GPX of it uploaded before. If any of them was uploaded by the user, or none ranks below the new one, it is `ignored`; otherwise it replaces them in one transaction, and the answer lists their Garmin ids in `replaced`. Ranking (`betterRecording`, owner decision 2026-12-14): a name starting with "GC" first (the owner names the walks they mean after the tour); then a recording with heart rate (`activities.has_heart_rate`: a worn device — a watch rather than a handheld; the Personal API doesn't name the device); then the longer one. **Which tour** (`tourForSynced`): the walk's own route decides, also when it replaces recordings; their tours count only when at least one sampled point is within the match radius of the route (`matchTours(…, { tourIds })`), the most touched first. In order: (1) the ad hoc tour of a recording it replaces, if touched — it was made from that recording and would otherwise stay behind empty; (2) the planned tour (`matchTours(…, { plannedOnly: true })`) it follows by ≥ 0.5 (`AUTO_MATCH_OVERLAP`); (3) the planned tour of a recording it replaces, if touched; else, as for a walk that replaces nothing, (4) an ad hoc tour with a walk that started on the same UTC day and whose route comes within the match radius of a sampled point (`sameDayAdhocTour`: a recording stopped and started again); else (5) it becomes an ad hoc tour — only after a real search (owner, 2026-12-14): a visited cache found since the walk began, or a stop of `SEARCH_STOP_S` (120 s; the owner's real searches stopped 270–660 s at least once, a walk-through takes about a minute) at a cache still to find; else `ignored`. An ad hoc tour is one outing (owner, 2026-12-14): a walk of another day never joins it, however much route it shares (the bulk test joined 2026 walks to 2025 ad hoc tours). **Remaking an ad hoc tour** (`rebuiltAdhoc`), whenever a walk joins one or replaces a recording in one: its kept walks and the new one, in time order, are joined into one track (`trackFromFixes`) and analysed like a walk; the ad hoc plan made from that (route, visited caches, totals, place) overwrites the tour in place (`SavedToursRepository.update` in the import's transaction), so it keeps its id and share link. Its name is the first walk named "GC…", else the first named one (seen in the bulk test: a "GC…" walk sat in a tour named after the handheld's default name). **Sport:** `activities.sport` (`walking` | `cycling`, migration `1790100000003`) comes from the push or, for an upload, from the GPX `<trk><type>` (`/cycl|bik|ride/i` → cycling); an unnamed ride's ad hoc tour is "Ride in <place>", and the Walks section says *cycled* / *km/h cycling*. Profile suggestions (FR-A4) learn walking speed from walks only. A walk already stored (`(owner_id, source, external_id)` unique) is `ignored`, and so is one the user deleted: `dismissed_walks (owner_id, source, external_id)` (migration `1790100000002`) is filled in the same statement that deletes a synced walk (`ActivitiesRepository.delete`) or its tour (`SavedToursRepository.delete`, a CTE that reads the walks before the cascade). It is personal data under the walks consent: in `personal-data.ts`, purged with the consent, cascaded with the account.

**Housekeeping** (BullMQ `garmin-housekeeping`, 10 attempts, exponential backoff from 60 s): job `forget` after withdrawing the walks consent and after account deletion (hooks run after GCTP's own transaction commits — `ConsentPurgeRegistry.registerAfterPurge` / `registerAfterAccountDeletion`); job `reconcile` daily, which forgets key holders that no longer exist or lack the consent. The privacy export adds `services.garminSync` (`registerExport`); if the service doesn't answer, the export says so instead of failing.

**Web:** Account → *Garmin Connect* (`GarminSection`, hidden when `available` is false): how to create a key (link to Garmin's key page), key + lifetime, the walks consent box when not yet given; once connected the state (valid until, last checked, walks imported, problem), a reminder from 7 days before expiry (`EXPIRY_REMINDER_DAYS`), *Sync now*, *Use a new key…* and *Disconnect* (walks stay).

## API

Session + CSRF; owner-scoped — another user's walk or tour is a `404`. Details in [api-surface.md](api-surface.md#imported-walks-fr-a1fr-a5-adr-0044).

- `POST /activities/preview` — multipart `file` → `ActivityPreview` (name, start/end, thinned points, distance, duration, moving speed, `matches`, `visits` with cache code/name/location, `foundByMe` and the `outcome` it has now).
- `POST /activities` — multipart `file`, `tourId?`, `outcomes` (JSON) → `{ activity, tourCreated }`. The server re-reads the file: what is stored is what it computed. `outcomes` is optional; the web client sends none (see *Outcomes*).
- `GET /tours/:tourId/activities` — the tour's walks with their tracks, newest first.
- `GET /activities/:id`, `PATCH /activities/:id` (`tourId?`, `outcomes?` — `"auto"` hands a cache back to the sync rule), `DELETE /activities/:id`.
- `GET /tours` summaries carry `origin`, `walkCount`, `walkedDays`, `lastWalkedAt`; walks carry `sport`.
- FIT or zip files → `400` "export the walk as GPX" until stage 2.

## Web

- **Import a walk** (`ImportWalkDialog`): from My tours (header — the tour is found from the walk — or a tour's footprints button) and from an opened tour's Walks section. Pick a GPX → preview → choose the tour (matches with their overlap, or a new ad hoc tour) → save. The visits list shows each cache's outcome as it stands (mostly *not synced yet*) and explains that the next sync fills them in. Without the walks consent the dialog shows what is stored and why, and saving needs the "I agree" box; it grants the consent, then stores.
- **My tours**: an *ad hoc* badge, *walked N×, last <date>* (N = days with a walk, `walkedDays`: two recordings of one outing are one); under it *Last walk: 12 caches · 9 found · 2 not found · 1 skipped* from `GET /activities/outings` (`ActivitiesService.outings`: per tour, the walks of its latest UTC day, counted by `outingStats` — each cache once, best outcome found > didn't find > not synced yet > skipped); a *Show* filter All / Walked / Not walked with counts, in the URL as `/tours?walked=yes|no`; deleting a tour says how many walks go with it.
- **Opened tour**: the Walks section (`TourWalks`) — per walk date, distance against the plan, duration, walking speed, its caches found / not found / skipped (`outingStats`); expanding shows the visits (outcome from sync, or set by hand: found / DNF / skipped) and plan-vs-walked per leg; delete. The walked tracks are drawn cyan with a dark blue edge over the orange planned line (`WalkedTrackLayer`, `gctp-walked-track-*`), and a cache's popup says *On your walk of <date>: 12 min · Found*. Walks load only online and while the opened tour is shown (not when re-planned).
