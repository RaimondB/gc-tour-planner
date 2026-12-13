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

**Ad hoc tour** (no tour chosen): a `StoredPlan` built from the walk — `polyline` = the thinned track, `orderedCacheIds` = the caches visited (not passed) in visit order with their snapshot, `parking` = the start (`type: "user"`), `legs: []`, totals from the walk, `placeLabel` from OSM places (ADR-0036); named after the track's name or the place, plus the date; `tours.origin = 'adhoc'`. The tour and the walk are inserted in one transaction.

## Storage

`activities` (migration `1790000000001`): owner, `tour_id` (cascade with the tour), start/end, `source` (`gpx` now; `fit`, `device` later), name, `points` JSONB (thinned track), `geom` LineString, `stats` JSONB (`ActivityStats`: totals, moving speed, stop time, visits with the user's outcome). The uploaded file is not kept. `tours.origin` (`1790000000000`) marks ad hoc tours. See [data-model.md](data-model.md).

Privacy ([ADR-0045](../adr/0045-privacy-policy-consent-and-data-deletion.md)): storing needs the `walks` consent (`POST /activities` → `403 { code: "walks_consent_required" }` without it; the preview stores nothing and needs none). `ActivitiesService` registers the `walks` purge: withdrawing deletes every walk **and every ad hoc tour** in the withdraw transaction. `activities` is listed in `personal-data.ts` (export, account deletion). Track positions and request bodies are never logged.

## API

Session + CSRF; owner-scoped — another user's walk or tour is a `404`. Details in [api-surface.md](api-surface.md#imported-walks-fr-a1fr-a5-adr-0044).

- `POST /activities/preview` — multipart `file` → `ActivityPreview` (name, start/end, thinned points, distance, duration, moving speed, `matches`, `visits` with cache code/name/location, `foundByMe` and the suggested outcome).
- `POST /activities` — multipart `file`, `tourId?`, `outcomes` (JSON) → `{ activity, tourCreated }`. The server re-reads the file: what is stored is what it computed, with the user's outcomes applied (a visit left out keeps its suggestion: found if already found or visited, skipped if walked past).
- `GET /tours/:tourId/activities` — the tour's walks with their tracks, newest first.
- `GET /activities/:id`, `PATCH /activities/:id` (`tourId?`, `outcomes?`), `DELETE /activities/:id`.
- `GET /tours` summaries carry `origin`, `walkCount`, `lastWalkedAt`.
- FIT or zip files → `400` "export the walk as GPX" until stage 2.

## Web

- **Import a walk** (`ImportWalkDialog`): from My tours (header — the tour is found from the walk — or a tour's footprints button) and from an opened tour's Walks section. Pick a GPX → preview → choose the tour (matches with their overlap, or a new ad hoc tour) and each visited cache's outcome → save. Without the walks consent the dialog shows what is stored and why, and saving needs the "I agree" box; it grants the consent, then stores.
- **My tours**: an *ad hoc* badge, *walked N×, last <date>*; deleting a tour says how many walks go with it.
- **Opened tour**: the Walks section (`TourWalks`) — per walk date, distance against the plan, duration, walking speed, finds; expanding shows the visits (outcome editable) and plan-vs-walked per leg; delete. The walked tracks are drawn cyan with a dark blue edge over the orange planned line (`WalkedTrackLayer`, `gctp-walked-track-*`), and a cache's popup says *On your walk of <date>: 12 min · Found*. Walks load only online and while the opened tour is shown (not when re-planned).
