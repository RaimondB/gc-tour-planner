# ADR-0043 — Garmin companion app: tours on the watch and the GPSMAP

- **Status:** Proposed
- **Date:** 2026-12-06
- **Deciders:** Raimond Brookman (owner)
- **Requirements:** [FR-D1–FR-D4](../requirements/devices.md); design: [design/devices.md](../design/devices.md).
- **Related:** [ADR-0033](0033-machine-ingestion-api.md) (machine auth, PAT seam — extended here), [ADR-0021](0021-auth-and-session-strategy.md) (auth contract), [ADR-0015](0015-isolated-network-dedicated-cloudflare-tunnel.md) / [ADR-0023](0023-staged-cloudflare-access-tunnel-removal.md) (edge access gate), [ADR-0037](0037-location-awareness-and-follow-mode.md) (follow mode), [ADR-0040](0040-ad-hoc-walk-planning.md) (ad-hoc walk), [ADR-0041](0041-e2e-in-ci-with-fake-osrm.md) (e2e in CI); [FR-T18](../requirements/tour-planning.md), [FR-W6](../requirements/web-app.md).

## Context

The owner navigates tours with a Garmin watch and a GPSMAP 67i handheld. Today the phone does all of it:

- **Battery.** A PWA only gets GPS while the screen is on (`LocationProvider` stops on `visibilitychange`; browsers give web pages no background location). A walk therefore runs screen-on, high-accuracy GPS, a WebGL map, a 15 s tick and replans every few minutes. A phone died during a walk.
- **Getting a tour onto a device takes too many steps.** Chrome's Web Share rejects `.gpx`, so the app downloads a file that the user opens in Garmin Explore and syncs, again after every change. Garmin Explore has no import API.
- **Geocaches arrive as plain waypoints.** Exports use `<wpt>` + `<sym>Geocache</sym>`, which the GPSMAP treats as ordinary waypoints, so its geocache list and approach alerts don't work for our caches.

The owner wants, for **every** tour (planned, saved, or an ad-hoc walk), a Komoot-like choice: navigate inside GCTP on the device, or put the route on the device and navigate with Garmin's own course navigation — and on the GPSMAP, the caches as real geocaches.

Research (2026-12-06, Garmin's Connect IQ documentation, developer agreement and forums) established:

- **Licensing.** The Connect IQ Developer Agreement places no restriction on the licence of the app's own source; GPL-3.0 apps are on the Connect IQ Store with public source. Garmin's *Program Materials* (SDK, compiler, device files, simulator, SDK samples/templates) may not be redistributed or hosted — never in the repo or a pushed image. Store submission grants Garmin a broad, irrevocable, royalty-free licence to the app (fine for code the owner holds; third-party contributions to the watch app need an inbound licence). Garmin's official sample apps are Apache-2.0 and reusable.
- **The FIT SDK licence is GPL-incompatible.** It covers the SDK and its documentation (including the bundled TypeScript declarations of `@garmin/fitsdk`), grants use only "for Licensee's internal business purposes, including to use the FIT protocol in any software created by Licensee", forbids distributing the SDK or derivatives under a source-disclosing licence, and makes the SDK Garmin "Confidential Information". It says nothing about FIT files produced, or about independent implementations — so even an own encoder in this GPL repo would rest on an untested reading.
- **A Connect IQ app can create native courses.** `Communications.makeWebRequest` with response type FIT (watches) or GPX (outdoor devices) makes the device "download and parse … and store the contained data"; the course appears in the native Courses menu and `System.exitTo(course.toIntent())` starts native navigation. No Garmin approval is needed. Once native navigation starts, our app is no longer running.
- **Garmin's Courses API** (how Komoot/Strava auto-sync) needs approval through the Garmin Connect Developer Program; new applications were paused for most of 2026 and approval remains uncertain.
- **Device constraints.** Web requests are relayed by the Garmin Connect phone app over Bluetooth at roughly 400–800 bytes/s; response-size limits are undocumented and device-dependent (≈8–32 KB reported); one request in flight is the safe pattern. GPS survives the app going inactive only while it records an activity. On iOS the Garmin Connect app must stay alive in the background. Watch apps get 512–768 KB on current watches; the GPSMAP 67/67i 2304 KB at API 3.2.

## Decision

### 1. One Connect IQ *device app* — "GCTP" — for watches and outdoor handhelds

A device app (not a widget or data field: only device apps can record activities and take input). **Target devices, in priority order: Fenix 8, GPSMAP 67i** (Vivoactive 4 later). The minimum API level is 3.2.0 (the GPSMAP 67i); newer-API features sit behind capability checks. Stage 0 measured both devices (see *Stage 0 results*).

**Repository split, for a clean licence position.** Everything that uses or depends on Garmin-licensed material lives in a **separate, private repository**, outside this GPL project: the Connect IQ watch app and the FIT course service (§6). This public repository keeps what is ours to publish under GPL — device pairing, the device API, GPX courses and the geocache GPX (§3–§5) — and talks to the private service only over HTTP. Nothing under Garmin's licences enters this repository, its dependencies, or its images.

### 2. Two navigation modes per tour (the Komoot model)

The app lists the user's saved tours, the open plan and a running ad-hoc walk; per item the user picks:

- **(A) Navigate in GCTP.** The app records a Walk/Hike activity (keeps GPS alive, lands in Garmin Connect), shows bearing and distance to the next cache, the stop list, Found / DNF / Skip, and vibrates on arrival. For an ad-hoc walk it also shows the deadline guard and replans via `POST /device/walks/replan`. Found/DNF/Skip are queued on the device and sent when the phone link is up.
- **(B) Navigate natively.** The app downloads the tour as a native course — **FIT on both the watch and the GPSMAP 67i** (stage 0: both turn a FIT download into a native course; a GPX download crashed the app on the Fenix 8 and became a plain track + waypoints on the GPSMAP) — and hands over to Garmin's course navigation (`exitTo(toIntent())`). Caches are course points (FIT `course_point` type `checkpoint`, named with the GC code), so the device's "Up Ahead" / approach alerts fire per cache. Our app is not running during (B); logging finds happens afterwards in GCTP.

### 3. Geocache-compatible export for the GPSMAP — deferred

**Stage 0 outcome:** a Pocket-Query-shaped GPX copied into `Garmin/GPX` on the owner's GPSMAP 67i **broke its Geocaching Live downloads** until the file was removed — the device's Live cache store and GPX geocache files don't mix. The owner's GPSMAP gets its caches from Geocaching Live, so the export below is **not built**: the GPSMAP gets the route from GCTP (mode B, FIT) and its geocaches from Live. A Connect IQ app also can't read the device's geocaches (`PersistedContent` has courses, routes, tracks, waypoints and workouts — no geocaches). The original plan is kept for the record:


The GPSMAP 67 series treats "GPX geocache files" in `Garmin/GPX` as geocaches: they appear in its Geocaching list, take hints and logging, and trigger **Setup → Geocaching → Proximity Alarm** ("an alert … when you are within a specified range of a geocache"). Plain waypoints get none of that. GGZ is not listed for the 67 — GPX only.

- **Format:** a Pocket-Query-shaped GPX — GPX 1.0 with the `groundspeak:cache` 1.0.1 extension, one `<wpt>` per tour cache (`name` = GC code, `sym` = `Geocache`, `type` = `Geocache|<type>`). For caches that came from an uploaded Pocket Query, the `<wpt>` element is **copied verbatim from the latest stored upload** containing it (hints, descriptions, attributes, logs — exactly what the device expects). Caches without a stored PQ record (Adventure Lab stages, hand-added) get a generated minimal record (name, type, container, difficulty, terrain, available/archived, and hints where known). This only returns to the user the data they uploaded.
- **Delivery:** "**GPX for GPSMAP (geocaches)**" on a tour downloads that file; it is copied over USB into `Garmin/GPX`. This is the only path Garmin documents for real geocaches.
- **Wireless paths are unproven:** Garmin Explore is documented to sync waypoints, courses and collections (not geocaches), and Connect IQ can't create geocaches (`PersistedContent` has no geocache type; it can only save waypoints). Both likely flatten caches to waypoints. Tested on the owner's 67i before anything is promised (plan stage 0). The route itself still goes wirelessly as a course (mode B, GPX on outdoor devices).
- **Later:** the GPSMAP writes offline logs to `Garmin/geocache_visits.txt`; importing that back to cross off Found/DNF is a possible follow-up.

### 4. Device pairing: device-code flow, per-device tokens

Following RFC 8628 (device authorization grant), not Connect IQ OAuth:

1. The app calls `POST /device/v1/pair` → `{ userCode, deviceCode, expiresIn, interval }` and shows the short `userCode`.
2. The user enters it on the **Account → Devices** page (signed-in session) and approves; the page names the device.
3. The app polls `POST /device/v1/token` with `deviceCode` → a random bearer token, scoped to the device routes, stored in `Application.Storage`. Poll answers are HTTP 200 with a `status` (`pending` / `expired` / `ok`): the phone relay doesn't reliably pass an error response's body to the app.

This is the per-user token store ADR-0033 deferred: tokens are stored **hashed** (a verifier, like passwords — consistent with the "no auth tokens in the DB" rule as ADR-0033 §5 clarifies), listed and **revocable** per device on the Account page, and scoped (`device:tours:read` now; `device:walk` with mode A). Routes use `@MachineAuth()` with a device-token guard and join the machine-auth inventory test. Sideloaded apps keep the token in unencrypted storage (Connect IQ encrypts only store-signed apps); revocation and narrow scope bound the damage.

### 5. Compact device API, versioned

New controller under **`/device/v1/*`**, separate from the browser API:

- `GET /device/v1/tours` — `[{ id, name, km, caches }]`.
- `GET /device/v1/tours/:id` — compact stops (short keys), path as an encoded polyline, decimated.
- `GET /device/v1/tours/:id/course.fit`, `…/course.gpx` — native course for (B).
- `POST /device/v1/walks/replan` — the stateless ad-hoc walk replan (ADR-0040) with a compact response.
- `POST /device/v1/finds` — queued Found/DNF from (A).

Responses target **≤ 8 KB**; stage 0 found a hard relay limit between 16 KB (fine) and 24 KB (`-402`) on both devices, independent of free memory. The MVP ships `tours` and `course.fit` (mode B); the rest come with mode A. The path is versioned because installed watch apps update slowly; `v1` stays backward-compatible until the store build moves on.

**Wire format: compact JSON, not gRPC or protobuf.** A Connect IQ app can only ask the phone's Garmin Connect app to make an HTTPS request (`makeWebRequest`); there is no socket, HTTP/2 or gRPC on the device, raw-byte responses need API 6.0.3 (not on the GPSMAP 67i), and Monkey C has no protobuf library. For JSON, the phone parses the response and sends the device Garmin's compact binary object form, so what crosses Bluetooth scales with the number of objects, keys and strings, not with JSON syntax. The device API therefore shapes payloads for that:

- flat arrays instead of lists of objects (`[[id, latE6, lngE6, etaMin], …]`), short keys, integers (micro-degrees, minutes);
- the route as one **encoded-polyline string**;
- static data once, then deltas: cache names and positions come with the tour; a walk replan returns only the new order and times by id;
- one request in flight, finds batched, and an "unchanged" answer when nothing moved (if the relay passes it through).

Stage 0 measures today's JSON against this shape on the target devices (bytes, seconds over Bluetooth, memory) before the format is fixed.

### 6. FIT courses from a private service using Garmin's FIT SDK

FIT course files are produced by a small **course service in the private repository**, using Garmin's official FIT SDK (`@garmin/fitsdk`, typed) as a licensee: it runs on our own server for our own service and is never distributed — squarely the SDK's internal use, and outside the GPL, which doesn't reach a separate program reached over HTTP.

- **Contract (owned by this repo, [design/devices.md §4](../design/devices.md#4-course-contract-fit-course-service)):** the API posts `{ name, points: [lng, lat, distanceM][] (≤ 600), coursePoints: [{ name, lng, lat, distanceM }] }` and gets `application/vnd.ant.fit` bytes back; messages `file_id` (course) → `course` → `lap` → `event` (timer start) → `record`s → `course_point`s (type `checkpoint`, GC code as name) → `event` (stop).
- **Optional:** the API proxies `GET /device/v1/tours/:id/course.fit` to the service named by an env knob (e.g. `FIT_COURSE_SERVICE_URL`). Unset (any deployment without the private component, including self-hosters of the public repo) → `404`, and the watch app offers mode (A) only; GPX courses (outdoor devices) and everything else keep working.

### 7. Edge access

The device routes must reach the API without a browser login, and a device can't complete one or hold an edge credential. The edge access gate in front of the deployments therefore needs a **path bypass** for `/api/device/*`; the app's bearer guard is the authentication there. The concrete edge configuration lives in the private ops runbook, not here.

### 8. Build and test

- **This repository:** pairing, device API, GPX courses, geocache GPX and the course-service client are tested like everything else: unit + integration in CI, and an e2e/contract test of the device endpoints (an interface change under ADR-0041) with a fake course service.
- **Private repository:** the watch app and the course service. Garmin's SDKs, device files and the developer signing key stay out of every repository and image. The watch app is built, and driven in Garmin's **simulator** (run headless in a local container with the SDK, device files and fonts mounted, never baked into an image), on the owner's machine; a self-hosted CI runner can come later. The course service is tested against the contract above.
- Device behaviour (memory, Bluetooth limits, GPS, native navigation) is validated on the owner's watch and GPSMAP; the simulator makes real HTTP requests but doesn't reproduce the relay's limits.
- Distribution starts as a **sideloaded** build; Connect IQ Store publication (with privacy policy, opt-in location, no Groundspeak/Garmin marks) is a later decision.

### 9. Walk sync and tours kept on the device (amended 2026-12-16)

The owner asked for two things after using the MVP: walks back in GCTP right after a tour, and tours that start without a phone connection.

- **Walk sync (FR-D3).** A Connect IQ app cannot read the recording of a native activity, so the device does not upload the walk itself. It asks GCTP to run the existing Garmin import now (`POST /device/v1/walks/sync`, ADR-0052): from a background service on `Background.registerForActivityCompletedEvent()` (API 3.0.10; both target devices) when its setting is on (default on), and from *Sync now*. Because the activity reaches Garmin Connect only after the phone uploaded it, GCTP retries a few times over ~15 minutes and stops at the first import. The route needs a new token scope, `device:walks:sync`; the guard now checks a scope per route and answers a missing scope with 403 (a 401 makes the app unpair). Existing pairings received the scope by migration rather than a forced re-pair: the request carries no data and only triggers the import of the user's own walks through a connection and consent the user set up in GCTP.
- **Tours on the device (FR-D4).** The app keeps the not-yet-walked tours (≤ 30) as native courses. Connect IQ stores downloaded courses (`PersistedContent`) only from the foreground, so the refresh runs when the app opens with a connection; the tour list carries a revision so only new or changed tours are downloaded, and the app removes its own courses (`getAppCourses()`) whose tour is gone. The courses also appear in the device's own Courses list, so a tour can be started even without the app. A setting (default on) turns it off and removes them.
- **Lists that scroll like the system's.** On touch devices (Fenix 8) the app uses the system `CustomMenu`, which scrolls by drag and flick like the native apps, with the tour's state as an icon in the gutter left of the divider like the native menus (`Menu2` cuts labels short and reserves a wide icon slot); the GPSMAP 67i (no touch) keeps the hand-drawn list (§8: `Menu2`'s focus is hard to see there and `CustomMenu` crashed it). The list shows the full tour name (a `label` in the list row), with distance to the start, length and caches as icons, nearest first (FR-D5).
- **Course names from the tour alone; courses known by id.** The short course name (≤ 16, stage 0) no longer gets `·2`, `·3` when another tour would share it: that numbering depended on the user's other tours, so saving or deleting one renamed another's course. Names now come from the tour alone (owner decision 2026-12-16) and may repeat; the app tells its courses apart by the course's own id (`Course.getId()`), and finds a downloaded course by the ids that were there before the download, since the GPSMAP's download iterator holds every course (stage 0).

## Stage 0 results (2026-12-06)

Measured with a throwaway sideloaded app on the owner's devices (Fenix 8, firmware 24.20; GPSMAP 67i, firmware 9.51) against temporary endpoints on the test deployment.

| Question | Fenix 8 | GPSMAP 67i | Consequence |
| --- | --- | --- | --- |
| Web requests via the phone relay | yes, ~0.3 s ping | yes, ~0.3 s ping | Both devices use the device API |
| Response size limit | 16 KB ok, 24 KB `-402` | same (2.3 MB free) | A relay limit, not memory: keep responses small |
| Walk-replan JSON, verbose (5.4 KB) vs compact (0.5 KB) | same latency; 13 KB vs 1.4 KB device memory | same | Compact shapes (§5) |
| FIT course download | native course | native course | One format: FIT for both |
| GPX course download | app crashes (request never sent) | track + plain waypoints | No GPX courses |
| Download iterator | the new course | **all** courses on the device | Find the downloaded course by name (since §9: the app's course not there before the download) |
| `exitTo(course.toIntent())` | "Launch Course?" prompt | same | Call once, from a settled view; a second call while pending throws |
| Course names | ~30 chars shown | ~24 chars shown | Short names (≤ 16; distinct until §9) |
| UI | — | system menu focus hard to see; `WatchUi.CustomMenu` crashes at launch; up/down arrive only as keys | Plain hand-drawn views; handle `KEY_UP`/`KEY_DOWN` |
| Geocache GPX in `Garmin/GPX` | — | broke Geocaching Live downloads | §3 deferred |

Not yet measured: alerts at course points while walking, GPS + recording with the app inactive, battery.

## Consequences

**Good**
- The phone stays in the pocket with the screen off in both modes; GPS and display move to devices built for hours of navigation.
- No manual sync: tours and courses arrive through the app; replans reach the watch automatically.
- Komoot-like choice per tour, without Garmin's partner approval.
- Builds on existing seams: stateless walk replan (ADR-0040), machine auth (ADR-0033).

**Costs and risks**
- A new language and toolchain (Monkey C) and a self-hosted build runner.
- New authenticated surface (pairing + device API) — security review and the machine-auth inventory apply.
- Undocumented response-size limits and the slow link force compact payloads and real-device testing.
- iOS needs the Garmin Connect app alive; handheld web-request support must be proven on the GPSMAP 67i before it's promised (its manual names both Garmin Explore and Garmin Connect as the phone app, and Connect IQ requests need a paired phone, not Wi-Fi).
- The GPSMAP's geocaches keep coming from Geocaching Live; GCTP supplies the route (§3).
- In mode (B) our app isn't running: no live Found/DNF or replans.
- A private component: deployments without it get no FIT courses (watches fall back to mode A); the device API contract is owned here and must stay backward-compatible for the private watch app.
- Two repositories to keep in step; the contract tests on both sides are what keep them honest.

## Alternatives considered

- **Garmin Connect Developer Program Courses API** (true auto-sync): approval-gated and paused for much of 2026. Not a dependency; revisit if access opens.
- **Keep the PWA and improve battery** (dark pocket view, coarser GPS, Wake Lock): helps, but a web page can't navigate with the screen off. Still worth doing for phone-only walks; separate change.
- **Download + Garmin Explore import** (the "To watch" route): works, but too many steps per change — the problem this ADR solves. Kept only as a fallback for devices without the app.
- **Watch app and an own FIT encoder in this public repository:** the Connect IQ agreement would allow a public GPL watch app, but an own encoder would still rest on the FIT licence's silence about independent implementations. The owner chose a clean licence position over keeping everything in one public repository.
- **Connect IQ OAuth** (`Authentication.makeOAuthRequest`): would need an OAuth authorization server in GCTP; the device-code flow is smaller and fits the existing session login.
- **Garmin's FIT SDK inside this repository:** its licence forbids distribution under GPL — even its TypeScript declarations carry the FIT licence.
- **A third-party MIT FIT encoder** (e.g. `@markw65/fit-file-writer`): its message tables are generated from Garmin's SDK, so it carries the same question.
- **No FIT at all:** watches would get mode (A) only; kept as the fallback when the course service is absent.
