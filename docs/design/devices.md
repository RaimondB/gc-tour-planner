# Companion devices — pairing, device API, course contract

Concrete design for [FR-D1–FR-D4](../requirements/devices.md); the why is [ADR-0043](../adr/0043-garmin-companion-app.md) (and [ADR-0059](../adr/0059-tour-caches-as-device-geocaches.md) for the cache file). This is the **integration** side only, kept brand-neutral: the device apps (today the GCTP app for Garmin devices) live outside this repository with their own design, and are bound only by the contract below (§7). Code: `apps/api/src/devices/`, wire shapes in `packages/shared/src/devices/`, the Account page section in `apps/web/src/features/devices/`.

## 1. Pairing (RFC 8628 device-code flow)

```
device                         API                              user (signed in)
  │ POST /device/v1/pair {model} │                                     │
  │ ───────────────────────────▶ │ device_pairings row (10 min)        │
  │ ◀── {userCode, deviceCode,   │                                     │
  │      expiresIn:600, interval:5}                                    │
  │ shows XXXX-XXXX              │   POST /devices/approve {userCode, name}
  │                              │ ◀───────────────────────────────────│
  │ POST /device/v1/token {deviceCode}  (every 5 s)                    │
  │ ───────────────────────────▶ │ pending → {status:"pending"}        │
  │                              │ approved → delete pairing, insert   │
  │ ◀── {status:"ok", token}     │   device_tokens row (hash) — once   │
  │ Authorization: Bearer token on every device request                │
```

- **Secrets.** `deviceCode` and the token are 256-bit random (base64url); only their SHA-256 is stored (`device_pairings.device_code_hash`, `device_tokens.token_hash`). A fast hash is enough for high-entropy secrets.
- **User code.** 8 letters from the RFC 8628 consonant alphabet (`BCDFGHJKLMNPQRSTVWXZ`, 20⁸ ≈ 2.6·10¹⁰), shown as `XXXX-XXXX`, unique among live pairings. `normalizeUserCode` accepts lower case, spaces and a missing dash. Guessing is bounded by the 10-minute life and the approve rate limit (10/min).
- **Poll answers** are always HTTP 200 with `status` `pending` | `expired` | `ok` (+ `token`): the Connect IQ phone relay does not reliably hand an error response's body to the app, so RFC 8628's `authorization_pending` / `expired_token` travel in the body. A spent, unknown or expired device code is `expired`; the token is returned once (the pairing row is deleted in the same transaction that inserts the token).
- **Clean-up.** Expired pairings are deleted whenever a new pairing starts. Revoking sets `device_tokens.revoked_at` (the row stays for the record).
- **Idle tokens.** A token whose `coalesce(last_used_at, created_at)` is older than `DEVICE_TOKEN_IDLE_DAYS` (180) is refused by the guard (`401`, as revoked) and left off `GET /devices`. `last_used_at` is stamped at most once a minute, so an app in use never comes near it.
- **First Google sign-in.** It drops the user's approved pairings and revokes all their tokens (`disconnectAll`, [auth-and-sharing.md §6a](auth-and-sharing.md#6a-the-first-google-sign-in-fr-p5b)); a device then gets `401` and returns to pairing. `approve` answers `401` when the user's session ended while it ran.
- **Rate limits** (Valkey-backed `ThrottlerGuard`): per client IP — pair 10/min, token 30/min, approve 10/min; per device token (`device:<tokenId>`, the guard runs after `DeviceAuthGuard`) — tours 30/min, course.fit 60/min, caches.gpx 60/min, places 60/min, walks/sync 6/min (`DEVICE_LIMITS`). Over a limit: `429`.
- **Pairing cap.** `pair` refuses with `429` while `MAX_LIVE_PAIRINGS` (1000) unexpired pairings exist, so a flood of pairings from many addresses can't grow the table without bound; a pairing lives 10 minutes.
- **Client header** (FR-D1.6). Device apps send `X-GCTP-Client: <app>/<version> (<details>)` on every request — the GCTP app for Garmin devices sends `GCTP-CIQ/<version> (<part number>; fw <x.yy>; ciq <a.b.c>)`, e.g. `GCTP-CIQ/0.9.0 (006-Bnnnn-00; fw 24.20; ciq 6.0.3)`: the device model by its part number, never a unique id. Only nginx reads it (`app="…"` in the access log, `infra/nginx.conf`); the API ignores it, so no client is refused or answered differently for it.
- **Phishing.** The approve form says to enter only a code the user's own device shows right now (RFC 8628 §5.4, remote phishing).
- **Store link** (FR-D1.7). `VITE_GARMIN_APP_URL` is built into the web app (`apps/web/src/lib/garmin-app.ts`), like the other public settings per deployment; `DevicesSection` and the welcome page's `GarminSection` show the link only when it is set. The value `soon` (capitals and spaces don't matter) shows a text that the app waits for approval instead; both pages take it from that same file. Any other value is used as the link and isn't checked: whoever sets it opens the link once ([how to set it](../sdlc/release-and-deploy.md#the-link-to-the-garmin-app)).

## 2. Endpoints

| Method + path | Auth | CSRF | Notes |
| --- | --- | --- | --- |
| `POST /device/v1/pair` | public | — | `{ model? }` → `PairResponse` |
| `POST /device/v1/token` | public | — | `{ deviceCode }` → `TokenResponse` |
| `POST /devices/approve` | session | yes | `{ userCode, name }` → 204; 404 unknown/expired/used code |
| `GET /devices` | session | — | `DeviceSummary[]` (active only) |
| `DELETE /devices/:id` | session | yes | Revoke; 404 if not the user's |
| `GET /device/v1/tours` | device bearer | — | `{ v: 1, t: [[id, name, meters, caches, rev, walks, lat, lon, label], …], all?: true, tag }`, or `{ v: 1, same: true }` for a known `?tag=` (§2a), newest first; `?w=0` only tours still to do (FR-D4), `?w=1` those and then the done ones; `rev` = `tours.updated_at` in seconds, `walks` = the tour's walk count, 1 for a tour done without a walk (§2a), `lat, lon` = `tours.start_point` (5 decimals), `label` = the name to list (§3); `?n=1–100` tours per part (default 30), at most 100 tours and 15,000 bytes in all (§2a); header `X-GCTP-Near: lat,lon` (rounded to 2 decimals server-side, used for this sort only, not stored or logged) → closest `tours.start_point` first, ties newest first (FR-D2.5); 400 bad `n`/position; 429 over the device limit |
| `GET /device/v1/tours/:id/course.fit` | device bearer | — | `?c=0` without course points, `?c=2` with them where you leave the path (§4) → `application/vnd.ant.fit`; 400 bad `c`; 404 unknown tour / no course service; 429 over the device limit |
| `GET /device/v1/tours/:id/caches.gpx` | device bearer | — | `?p=` part from 0 (default 0), `?h=0` without hints → `application/gpx+xml`, `Content-Disposition: attachment; filename="gctp-tour-<id>-<p>.gpx"`; ≤ 35 caches per part (§4c); 400 bad `p` / `h`; 404 unknown tour / part past the end; 429 over the device limit |
| `GET /device/v1/tours/:id/places` | device bearer | — | `DeviceCachePlaces` `{ v: 1, r, c: [lat, lon, …] }` (§4d); 404 unknown tour; 429 over the device limit |
| `POST /device/v1/walks/sync` | device bearer, scope `device:walks:sync` | — | `{ a?: 1 }` → 200 `DeviceSyncResult` `{ s, n, l }` (FR-D3, §4a); 429 over the device limit |

Scopes: `DeviceAuthGuard` checks the scope a route names with `@DeviceScope()` (default `device:tours:read`). An active token without it gets **403** — never 401, because the device app forgets its pairing on a 401. New pairings get both scopes; migration `1790100000005` granted `device:walks:sync` to the tokens paired before FR-D3.

The device API is versioned (`/device/v1`) because installed device apps update slowly; v1 stays backward-compatible. Payloads are flat arrays with short keys: the relay turns JSON into a binary object form whose size scales with objects and keys (ADR-0043 §5). Stage 0 measured a hard relay limit between 16 and 24 KB on both target devices; the tour list for 30 tours is about 4 KB, and never more than 15,000 bytes.

### 2a. Tour list: how much fits, `all` and `tag` (FR-D2.8)

`DeviceToursService.list()` sorts and picks the tours; `deviceTourList()` (`device-tour-list.ts`, pure) makes the answer of them.

- **To do or done.** `tourDone()` in `packages/shared` decides, the same function as on the site ([ADR-0057](../adr/0057-found-status-source-and-tours-still-to-find.md)): a tour is done with a walk, or when every cache that can still be found is found. A tour done **without a walk goes out with `walks` = 1**. Device apps read `walks` above 0 as walked, so installed ones treat it correctly without an update, and 0 always means still to do. So `walks` isn't an exact count for such a tour: 1 can mean one walk or none.
- **Number.** `n` counts for each part (tours to do, done ones); `DEVICE_TOUR_MAX` (100) counts for the whole answer. With `?w=1` the tours to do come first, so the done ones get the places that are left. Without `w` (clients before FR-D4) the list stays the newest of all tours, done or not.
- **Size.** `DEVICE_TOUR_LIST_BYTES` (15,000) counts the whole answer in UTF-8, so a letter with an accent counts fully; `v`, `all` and `tag` are included. The list stops at the first tour that doesn't fit: no shorter one after it, and no done one, takes its place. With usual names, 100 tours fit.
- **`all: true`** when every tour of the user still to do is in `t`, also when there are none. Otherwise the field is **absent**, not `false`. It says nothing about done tours.
- **`tag`** is the first 22 characters of the SHA-256 (base64url) of the rows in the answer, sorted, plus whether `all` is there. So it changes when a tour in the list is added, renamed, edited, walked, done, to do again or deleted, and stays the same when only the order does, such as from another position. When not all tours fit, another position can bring other tours, and then the tag differs too. Known limit: `rev` counts whole seconds, so when a list is fetched between two edits of a tour within the same second, and the second edit changes nothing else in the row, the tag and `rev` stay the same and the device misses that edit until the tour changes again.
- **`?tag=`** the controller builds the list as always and compares: equal → `{ v: 1, same: true }`, anything else → the whole list, never a `400`. Only a far too long address is refused, before it gets here. It saves the transfer to the device, not the work on the server.
- **Why not the ETag of [ADR-0053](../adr/0053-freshness-check-for-tour-and-walk-reads.md):** a device app can't read response headers, and that ETag is the version of all the user's data, so it also changes after an import or a find that leaves the list as it was.

## 3. Device names

Both names come from **the tour alone** — never from the user's other tours — so a tour's names change only when the tour itself does (renamed, or re-planned to another distance), never because another tour was saved or deleted.

`deviceName()` (in `device-tours.service.ts`) names the native course, at most 16 characters:

1. `placePart(name)`: drop distance tokens (`8.3 km`, `10km`), cache-count tokens (`12 caches`, `15c`, `40cal`) and separators (`—`, `·`, `-`, `_`, …).
2. Cut it to 11 characters in the middle (`Bospark noordoost` → `Bospa…doost`) — tours in one place usually differ at the end.
3. Append the measured distance (`6.2k`; `12k` from 10 km).

Two tours of the same place and distance can share that name, so a device app must tell its stored courses apart by its own handle for them (Garmin: the course's id), never by name. The name stays short because devices shorten long course names in their own course lists (ADR-0043 stage 0: ~24–30 characters shown).

`deviceLabel()` gives the list row's `label`, the name for an app to list: the whole `placePart` (cut in the middle beyond 40 characters), without the distance, which the row carries separately.

## 4. Course contract (FIT course service)

FIT files are produced by an **optional, separate** course service (outside this repository; it uses Garmin's FIT SDK under its own licence — ADR-0043 §6). This repository owns the HTTP contract and the geometry (`course-geometry.ts`):

```
POST {FIT_COURSE_SERVICE_URL}/course.fit
Content-Type: application/json
{ "name": "Wageningen 8.3k",
  "points": [[lng, lat, distanceM], …],               // ≤ 600, distance cumulative from 0
  "coursePoints": [{ "name": "GC12345", "lng": …, "lat": …, "distanceM": …,
                     "type": "navaid" }, …] }         // type: optional
→ 200 application/vnd.ant.fit
```

- **Path:** the stored plan's legs joined in order (its polyline when it has none). Each leg is Douglas–Peucker thinned on its own, all with the same tolerance, from 2 m upwards until the whole path is ≤ 600 points (a FIT record is ~17 bytes → ≤ ~10 KB). A leg's end is always kept.
- **Course points**, one per cache in tour order, at the cache, named with its GC code. Their distance is where the leg to that cache ends on the path. Not at the sum of the legs' metres, because the drawn route also holds stretches that no leg counts: after a group of caches close together, the next leg starts at the group's first cache, so the line goes back there. Without legs (such as a tour made from an imported walk), at the route's **first close pass** (≤ 40 m, projected onto the segment) after the previous cache, else the nearest point — so a loop that ends where it started doesn't pull early caches to the finish.
- **Without course points** (`?c=0`): the same name and path, with `coursePoints` empty. For a device that already holds **all** the tour's caches as geocaches (§4c): such a device can draw course points away from their caches. A solved mystery is not lost by it: tested on a handheld, its icon is at the solved place. A device app asks for it only once every part of the cache file has arrived, and otherwise asks without `c`.
- **Course points where you leave the path** (`?c=2`, form `on-path`), for a device that marks the caches themselves (§4d): the warning comes at the path, and from there the mark shows the way. Each is named `#<number> <GC code>`, the number being the cache's place in the tour as on the web map, and has type `navaid`. Its place and its distance come from the stretches without a path that the leg to the cache already carries (`offPath`, [ADR-0051](../adr/0051-off-path-stretches.md)):

  | The leg to the cache | Course point |
  | --- | --- |
  | ends with a stretch without a path | where that last stretch starts |
  | has no path at all (caches closer to each other than to any path) | at the cache |
  | ends on a path, or was saved before `offPath` existed | where the leg ends |
  | doesn't exist (a tour without legs) | at the route's first close pass, as above |

  `cutWherePathEnds()` cuts such a leg in two before thinning, so the spot stays on the line: the line can hold a few more points than in the other forms, within the same limit of 600. A mapped side path up to the cache counts as path.
- **Values of `c`:** absent or `1` = at the caches, `0` = none, `2` = where you leave the path; any other value is `400`. An API that doesn't know a value yet answers `400` to it, and one from before `c` existed ignores `c` and sends the course points at the caches. A device app that gets `400` asks again without `c`.
- **Courses already on a device** keep the points they were downloaded with until they are downloaded again: `rev` follows only the tour, not how a course is built or which form was asked for. An app that wants another form of a course it holds downloads it again.
- **Course point type:** `type` is optional, a FIT course point type by its name in the FIT profile. Absent, the service writes `generic` (FIT 0), which a watch draws as a flag — no type looks like a geocache, and a device that takes GPX gets the caches as geocaches as well (§4c, ADR-0059). Only `c=2` sends one: `navaid` (FIT 50), a crosshair on a watch, easy to tell from the marks at the caches. The API chooses it, so another icon needs no new device app. The course service must support `type` before a device app uses `c=2`; until then those points can come out as `generic`. Until ADR-0059 the type was `checkpoint` (ADR-0043); a course already on a device keeps its icons until its tour changes.
- `FIT_COURSE_SERVICE_URL` unset → the client reports disabled and the route answers 404; a service error or timeout (10 s) is logged and answered 404.

## 4a. Walk sync from the device (FR-D3)

`GarminService.syncFromDevice(userId, afterActivity)` runs the same sync as **Sync now** (`POST /garmin/sync`, ADR-0052) and maps the outcome to a status, because the relay drops error bodies: `not_connected` (the sync service has no key for the user), `key_problem` (the sync reported a key problem), `unavailable` (sync service off, down, or Garmin unreachable), else `ok` with `n` imported.

After an activity (`a: 1`) with nothing imported — the phone usually needs a minute or two to upload the activity to Garmin Connect — it queues a follow-up job (`follow-up` on the `garmin-housekeeping` queue) with waits `FOLLOW_UP_WAITS_MS` = 1, 2, 4, 8 minutes (tries at about 1, 3, 7, 15 minutes). Each try syncs; it queues the next only while nothing came in, and stops on `not_connected` or a key problem. Job ids `follow-up-<user>-<attempt>` keep one chain per user: a second activity inside the window joins the running chain.

**Cooldown.** One sync per user a minute asks the sync service: `take()` on Valkey key `garmin:device-sync:<user>` (`SET … PX 60000 NX`, `DEVICE_SYNC_COOLDOWN_MS`). Inside the cooldown the answer is `ok`, `n` 0 without a call; with `a: 1` it still queues the follow-up chain (which joins a running one), so the walk of a second activity isn't missed.

A device app sends `a: 1` when an activity has just ended on the device (the Garmin app: from a background service, when its user setting allows) and no `a` for a user's *Sync now*.

## 4b. Tours kept on the device (FR-D4)

What the list gives a device app that keeps the tours the user chose as native courses, so they start offline:

- **Which:** the user chooses in the app; GCTP doesn't know the choice. `?w=0` → the tours still to do, to choose from (newest first; how many, and what counts as done: §2a); `?w=1` → those, then the done ones, for an app that lists those too (it can mark them from `walks` and download their course only when started).
- **When to download:** a course whose `rev` or `name` differs from the one the app stored is out of date. One course download at a time, as for every device request.
- **When to remove:** when the user asks, when a newer version has replaced the course, and all courses when the device is unpaired (also after a `401`). For "remove the tours that are done", a tour counts as done or deleted only when it is in the list with `walks` above 0, or is missing from an answer with `all: true`. Missing from an answer without `all`, it may only not have fitted (§2a): keep the course.
- **Telling courses apart:** by the app's own handle for the stored course, not by name (§3).
- **Distance and nearest first:** from the row's start (`lat, lon`) and the device's own position, computed on the device, also without a connection. An app that wants the closest tours to be the ones in the list sends its rough position with the request (`X-GCTP-Near`, §2): rounded to about 1 km, used only for that sort, not stored or logged.

How an app does this (when it refreshes, its settings, its storage, its list) is the app's own design, outside this repository.

## 4c. Cache file (FR-D2.6)

`DeviceToursService.cachesGpx(userId, tourId, part)` → `cacheGpx()` (`cache-gpx.ts`, pure). For devices that take a GPX download, so a tour's caches appear as real geocaches and not only as course points.

- **Which caches:** `plan.orderedCacheIds` sliced by part, `DEVICE_CACHE_PART` (35) each (the planner caps a loop at 50, so at most two parts); a device app asks for parts `0 … ⌈caches ÷ 35⌉ − 1` from the list row's `caches`. A part past the end is 404.
- **Each cache:** location from the tour's saved snapshot (`plan.caches`, the one the course uses); code, name, type, size, D/T, `archived`/`disabled` and found (`effective_finds`, the user's found-source choice, ADR-0057) from `CachesRepository.findByIds`, the hint from `findHints` (both owner-scoped; `?h=0` skips the hints). A cache no longer in the user's data keeps the snapshot's code, type, name and location, without D/T.
- **Form:** GPX 1.0 with the Groundspeak cache extension, the compact form of a pocket query:

  ```xml
  <wpt lat="…" lon="…"><name>GC12345</name><desc>name</desc>
    <sym>Geocache | Geocache Found</sym><type>Geocache|Traditional Cache</type>
    <groundspeak:cache id="<row id>" available="True|False" archived="True|False">
      <groundspeak:name>…</groundspeak:name><groundspeak:type>…</groundspeak:type>
      <groundspeak:container>Small | … | Not chosen</groundspeak:container>
      <groundspeak:difficulty>1.5</groundspeak:difficulty><groundspeak:terrain>2</groundspeak:terrain>
      <groundspeak:encoded_hints>plain text, one line, ≤ 200 characters</groundspeak:encoded_hints>
    </groundspeak:cache></wpt>
  ```

  Unknown D/T and an empty hint are left out. ~550 B a cache plus its hint (median 30 characters in real pocket queries, 99 % under 250): a typical part is ~20–25 KB; the worst case (long names, 200-character hints full of escaped characters) stays under 33 KB, the largest file seen to pass the phone relay (`cache-gpx.spec.ts` checks it). A longer hint is cut to `DEVICE_HINT_MAX` (200) characters, ending in `…`; whitespace becomes single spaces.
- **Hint:** `caches.hint`, the export's `<groundspeak:encoded_hints>` — plain text in the file (geocaching.com only shows hints ROT13-encoded); kept whole in the database; caches imported before then are filled from the stored uploads by `node dist/scripts/backfill-hints.js` in the api container (`src/gpx/hint-backfill.ts`: newest export wins, only `hint` changes, safe to re-run). Sent in the hint field, not the description, so a device shows it only when asked.
- **Types:** `GROUNDSPEAK_TYPE` (`packages/shared/src/gpx/groundspeak-type.ts`), the inverse of the parser's `normalizeCacheType` (unit-tested round trip) except `Adventure Lab` → `Virtual Cache` (a handheld drops `Lab Cache`) and `Other` → `Unknown Cache`.
- **Name of the file:** `Content-Disposition: attachment; filename="gctp-tour-<id>-<p>.gpx"`. A device that keeps the file under that name would replace a tour's earlier file instead of adding one; whether a device does is for the device app's tests (Connect IQ itself can't name the file).
- **What a device does with it** (found on a Garmin handheld; ADR-0059): each download is kept as its own file; a code the device already holds — from an earlier file or the official Geocaching data — keeps its details and found state; later files only add codes. A device app should therefore fetch a tour's file **once per `rev`**, and only when the user allows it.

## 4d. Places of the caches (FR-D2.7)

`DeviceToursService.cachePlaces(userId, tourId)`. For a device that marks a tour's caches as saved locations, beside the course points of `c=2` (§4).

- **`c`:** flat `lat, lon` (5 decimals) per id in `plan.orderedCacheIds`, from the tour's saved snapshot (`plan.caches`). The n-th pair is the cache numbered n on the web map and in the `c=2` course points: `stopsOf()` makes the stops for both. A cache missing from the snapshot is `null, null`. A cache since removed from the user's data is still in the snapshot, so it keeps its position.
- **`r`:** the tour's `rev`, as in its list row. An app uses the places only with a course of the same `rev`; otherwise the tour changed in between, and the numbers may differ. `rev` is precise to the second: two changes within one second share it.
- **Size:** under 1.2 KB for 50 caches. No codes or names: the course points have those.
- **No course service needed:** this answers also where `course.fit` is `404`.

## 5. Data

`device_tokens` (`1788000000000`; scopes widened by `1790100000005`) and `device_pairings` (`1788000000001`) — see [data-model.md](data-model.md#device-tokens-and-pairings-fr-d1).

## 6. Tests

- Unit: course geometry (thinning per leg, fallback placement), the course a saved tour gives (`device-tours.service.spec.ts`: each cache where its leg ends, also after a group of close caches, with a cache missing from the snapshot and on a thinned path; the same line without course points; with `c=2` each place in the table of §4, the same spot passed twice, an edited leg and a full tour of 50 caches), the places of the caches, device names, user-code normalisation, the cache GPX (`cache-gpx.spec.ts`: form, read back by our own parser, found, Adventure Lab as Virtual, escaping), the HTTP answers of the course and the cache file (`device-api.downloads.spec.ts`: options, content type, file name), the type map round trip.
- Unit: the tour list over HTTP (`device-api.list.spec.ts`: `n` and the position, the limits in number and bytes, `all`, `tag` and `?tag=`). That a real change to a tour changes the tag is in the integration tests.
- Unit: per-device rate limits (`device-api.throttle.spec.ts`: one device over the limit gets 429, another doesn't), the walk-sync cooldown store.
- Integration (PostGIS): the pairing lifecycle (pending → approve → token once → spent), refusals (unknown/expired/approved codes), the pairing cap (429), the guard with active/revoked/idle tokens and per-route scopes (403 without the scope), owner scoping of the tour list, course, places of the caches and cache file (current details, saved location, found state, a removed cache from the snapshot, parts), 404 without a course service. DI wiring spec for the module slice (incl. `GarminModule` exporting `GarminService`, `CachesModule` exporting `CachesRepository`). The walk sync from a device (statuses, follow-up chain, cooldown) is in `garmin.integration.spec.ts`.
- E2E (`device-pairing.smoke.spec.ts`): pair through the API as the device does, approve on the Account page, use the device API, revoke.
- Inventories: `public-inventory.spec.ts` (pair, token) and `machine-auth-inventory.spec.ts` (tours, course.fit, caches.gpx, places, walks/sync).

## 7. Other device brands

The integration is not Garmin-specific. A device app for another brand would reuse, unchanged:

- pairing (RFC 8628 user code on a small screen, per-device token, revocation on the Account page — §1);
- the tour list and its semantics (§2, §2a, §3, §4b), the places of the caches (§4d) and the walk-sync trigger (§4a);
- the response rules shaped by the weakest link (small, flat payloads; errors as `200` + status where a relay may drop bodies).

Brand-specific are only: the **course format** (FIT for Garmin, via the optional course service of §4 — another brand would add its format as another `course.<ext>` route, e.g. GPX, behind its own adapter; the cache file of §4c is already plain GPX) and the **activity source** the walk sync imports from (Garmin Connect today, ADR-0052; another brand needs its own source connection). The Account page section is named for Garmin today ("Garmin devices"); it lists every paired device.
