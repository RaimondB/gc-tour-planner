# Garmin companion — pairing, device API, course contract

Concrete design for [FR-D1–FR-D5](../requirements/devices.md); the why is [ADR-0043](../adr/0043-garmin-companion-app.md). Code: `apps/api/src/devices/`, wire shapes in `packages/shared/src/devices/`, the Account page section in `apps/web/src/features/devices/`.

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
- **Rate limits** (Valkey-backed `ThrottlerGuard`, per client IP): pair 10/min, token 30/min, approve 10/min.

## 2. Endpoints

| Method + path | Auth | CSRF | Notes |
| --- | --- | --- | --- |
| `POST /device/v1/pair` | public | — | `{ model? }` → `PairResponse` |
| `POST /device/v1/token` | public | — | `{ deviceCode }` → `TokenResponse` |
| `POST /devices/approve` | session | yes | `{ userCode, name }` → 204; 404 unknown/expired/used code |
| `GET /devices` | session | — | `DeviceSummary[]` (active only) |
| `DELETE /devices/:id` | session | yes | Revoke; 404 if not the user's |
| `GET /device/v1/tours` | device bearer | — | `{ v: 1, t: [[id, name, meters, caches, rev, walks, lat, lon, label], …] }`, newest first, ≤ 30; `?w=0` only tours without a walk (FR-D4), `?w=1` those and then the walked ones (≤ 30 each); `rev` = `tours.updated_at` in seconds, `walks` = the tour's walk count, `lat, lon` = `tours.start_point` (5 decimals), `label` = the name to list (§3) |
| `GET /device/v1/tours/:id/course.fit` | device bearer | — | `application/vnd.ant.fit`; 404 unknown tour / no course service |
| `POST /device/v1/walks/sync` | device bearer, scope `device:walks:sync` | — | `{ a?: 1 }` → always 200 `DeviceSyncResult` `{ s, n, l }` (FR-D3, §4a) |

Scopes: `DeviceAuthGuard` checks the scope a route names with `@DeviceScope()` (default `device:tours:read`). An active token without it gets **403** — never 401, because the device app forgets its pairing on a 401. New pairings get both scopes; migration `1790100000005` granted `device:walks:sync` to the tokens paired before FR-D3.

The device API is versioned (`/device/v1`) because installed device apps update slowly; v1 stays backward-compatible. Payloads are flat arrays with short keys: the relay turns JSON into a binary object form whose size scales with objects and keys (ADR-0043 §5). Stage 0 measured a hard relay limit between 16 and 24 KB on both target devices; the tour list for 30 tours is ~1–2 KB.

## 3. Device names

Both names come from **the tour alone** — never from the user's other tours — so a tour's names change only when the tour itself does (renamed, or re-planned to another distance), never because another tour was saved or deleted.

`deviceName()` (in `device-tours.service.ts`) names the native course, at most 16 characters:

1. `placePart(name)`: drop distance tokens (`8.3 km`, `10km`), cache-count tokens (`12 caches`, `15c`, `40cal`) and separators (`—`, `·`, `-`, `_`, …).
2. Cut it to 11 characters in the middle (`Bospark noordoost` → `Bospa…doost`) — tours in one place usually differ at the end.
3. Append the measured distance (`6.2k`; `12k` from 10 km).

Two tours of the same place and distance can share that name. The watch app doesn't rely on it being unique: it keeps, per tour, the id of the course it downloaded (`PersistedContent.Course.getId()`), and finds, replaces and removes courses by that id. The name stays short because a device may shorten long course names in its own course list.

`deviceLabel()` gives the list row's `label`, the name the watch shows: the whole `placePart` (cut in the middle beyond 40 characters), without the distance — the watch shows that on the row's second line, and runs a label that doesn't fit as a ticker.

## 4. Course contract (FIT course service)

FIT files are produced by an **optional, separate** course service (outside this repository; it uses Garmin's FIT SDK under its own licence — ADR-0043 §6). This repository owns the HTTP contract and the geometry (`course-geometry.ts`):

```
POST {FIT_COURSE_SERVICE_URL}/course.fit
Content-Type: application/json
{ "name": "Wageningen 8.3k",
  "points": [[lng, lat, distanceM], …],               // ≤ 600, distance cumulative from 0
  "coursePoints": [{ "name": "GC12345", "lng": …, "lat": …, "distanceM": … }, …] }
→ 200 application/vnd.ant.fit
```

- **Path:** the stored plan's polyline, Douglas–Peucker thinned from 2 m tolerance upwards until ≤ 600 points (a FIT record is ~17 bytes → ≤ ~10 KB).
- **Course points**, one per cache in tour order: with the plan's per-leg metres, at the cumulative leg distance scaled to the drawn path's length (legs include the walk back to the car); without legs (solver plans), at the route's **first close pass** (≤ 40 m, projected onto the segment) after the previous cache, else the nearest point — so a loop that ends where it started doesn't pull early caches to the finish.
- `FIT_COURSE_SERVICE_URL` unset → the client reports disabled and the route answers 404; a service error or timeout (10 s) is logged and answered 404.

## 4a. Walk sync from the device (FR-D3)

`GarminService.syncFromDevice(userId, afterActivity)` runs the same sync as **Sync now** (`POST /garmin/sync`, ADR-0052) and maps the outcome to a status, because the relay drops error bodies: `not_connected` (the sync service has no key for the user), `key_problem` (the sync reported a key problem), `unavailable` (sync service off, down, or Garmin unreachable), else `ok` with `n` imported.

After an activity (`a: 1`) with nothing imported — the phone usually needs a minute or two to upload the activity to Garmin Connect — it queues a follow-up job (`follow-up` on the `garmin-housekeeping` queue) with waits `FOLLOW_UP_WAITS_MS` = 1, 2, 4, 8 minutes (tries at about 1, 3, 7, 15 minutes). Each try syncs; it queues the next only while nothing came in, and stops on `not_connected` or a key problem. Job ids `follow-up-<user>-<attempt>` keep one chain per user: a second activity inside the window joins the running chain.

On the device (outside this repository) a background service registered with `Background.registerForActivityCompletedEvent()` sends the request for walking, hiking and cycling activities when the app's *Sync walks after an activity* setting is on (default on); *Sync now* in the app's settings sends it without `a`.

## 4b. Tours kept on the device (FR-D4)

The device app (outside this repository, which keeps its own design notes) keeps the not-yet-walked tours as native courses so they start offline. Connect IQ lets an app store courses (`HTTP_RESPONSE_CONTENT_TYPE_FIT` downloads into `PersistedContent`) only in the foreground, so the refresh runs whenever the app opens with a connection: fetch `GET /device/v1/tours?w=0`, download the course of every row whose `rev` or name differs from what it stored, and remove its own courses (`PersistedContent.getAppCourses()` → `remove()`) whose tour is gone, walked or changed. The list and the tour → course mapping live in the app's storage, so the list and *Start* work offline. Off (*Keep tours on the device*): the app removes its courses and downloads a course when a tour is started.

- **Course identity.** The app keeps, per tour, the **course's own id** (`Course.getId()`) with the `rev` and name it was built from, and finds, reuses, replaces and removes courses by that id — never by name, since two tours may share a course name (§3). After a download it takes the app's course of the tour's name that wasn't there before the request: the response's iterator holds the new course on the Fenix 8 but every course on the GPSMAP 67i (ADR-0043 stage 0). Starting a tour uses its stored course when it is still up to date (FR-D4.6), so a second start never adds a copy.
- *Show walked tours* lists `?w=1` instead: the same not-walked rows plus the walked ones, which the app marks walked (from the row's `walks`) and lists after the not-walked ones and never keeps as courses.
- With a position (`Position.getInfo()`, then a one-shot fix; *Positioning* permission) the app shows the distance to each start and sorts nearest first, open tours before walked ones; the position stays on the device.
- **The list (FR-D5).** Touch devices use the system `CustomMenu` (native drag and flick) with the tour's state as the row's icon in the gutter left of the divider (`DIVIDER_TYPE_ICON`, CIQ 5.0.1+); the rows draw the name (ticker when too long) and the stats line themselves, so the name gets the full width. The GPSMAP 67i keeps a hand-drawn list (ADR-0043 §8) with a coloured bar per row.

## 5. Data

`device_tokens` (`1788000000000`; scopes widened by `1790100000005`) and `device_pairings` (`1788000000001`) — see [data-model.md](data-model.md#device-tokens-and-pairings-fr-d1).

## 6. Tests

- Unit: course geometry (thinning, leg-based and fallback placement), device names, user-code normalisation.
- Integration (PostGIS): the pairing lifecycle (pending → approve → token once → spent), refusals (unknown/expired/approved codes), the guard with active/revoked tokens and per-route scopes (403 without the scope), owner scoping of the tour list and course, 404 without a course service. DI wiring spec for the module slice (incl. `GarminModule` exporting `GarminService`). The walk sync from a device (statuses, follow-up chain) is in `garmin.integration.spec.ts`.
- E2E (`device-pairing.smoke.spec.ts`): pair through the API as the device does, approve on the Account page, use the device API, revoke.
- Inventories: `public-inventory.spec.ts` (pair, token) and `machine-auth-inventory.spec.ts` (tours, course.fit, walks/sync).
