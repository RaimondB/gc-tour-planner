# ADR-0042 — PWA share-target import of GPX / Pocket Query zips

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Raimond Brookman (owner)
- **Related:** [ADR-0028](0028-pwa-installability-offline-and-native-share.md) (PWA install), [ADR-0029](0029-frontend-offline-resilience-caching-and-state.md) (SW/offline/caching rules), [ADR-0032](0032-service-worker-mediated-gpx-download.md) (SW-staged Cache Storage pattern), skill [`frontend-pwa-offline`](../../.claude/skills/frontend-pwa-offline/SKILL.md), [FR-I21](../requirements/ingest.md), [FR-W7](../requirements/web-app.md)

## Context

Cache data goes stale unless the user re-uploads their Pocket Queries. The
user downloads a PQ from geocaching.com themselves while logged in; GCTP never
fetches it for them. On a phone, the friction is everything after the download:

- A PQ download is a **`.zip`** holding two GPX files: `<id>.gpx` (the caches)
  and `<id>-wpts.gpx` (their additional waypoints). The upload dropzone only
  takes a single `.gpx`/`.xml`, so the user had to unzip it on the phone and
  upload twice, caches first.
- Other geocaching.com downloads (e.g. "download the caches in view") are a
  single `.gpx`.
- Getting a downloaded file into the installed app means opening GCTP, finding
  the upload screen and picking the file from storage.

Android's share sheet already offers "Share → app" for a fresh download. An
installed PWA can join that sheet with the
[Web Share Target](https://w3c.github.io/web-share-target/) manifest member.

## Decision

### 1. Import batches; zips travel compressed

One **import batch** is any mix of `.gpx`/`.xml` files and `.zip` files, from
the dropzone (now `multiple`) or a share. The zip, classification and order
logic lives once in `@gctp/shared/gpx` (`batch.ts`, using
[fflate](https://github.com/101arrowz/fflate), MIT) and runs in both the
browser and the API:

1. **Zip members**: only `*.gpx`, skipping directories and `__MACOSX/`.
   Zip-bomb limits on the *declared* sizes, before anything is inflated:
   ≤ 20 members, each ≤ 64 MB uncompressed (the per-GPX upload cap),
   ≤ 128 MB per zip (and per browser batch). Members over a limit are reported
   as rejected, not silently dropped.
2. **Classification** by sniffing the first ~64 KB: *cache file*
   (`<groundspeak:cache`; Lab2Gpx Adventure Lab files are a cache file with the
   `lab2gpx` extension), *waypoint file* (a `<gpx>` with `<wpt>` but no cache
   elements, e.g. a PQ's `-wpts.gpx`), or *rejected* (not GPX, or no `<wpt>`).
   UX only; the parser stays the authority.
3. **Order**: cache files before waypoint files (by class; the `-wpts` name is
   only a tie-breaker). The server resolves a waypoint's parent against caches
   the user already owns, so caches-first means a fresh PQ's waypoints always
   find their parents.

The browser opens a zip only to show its files (review screen, result rows).
It **uploads the original zip** to `POST /gpx/upload-zip`, which ingests each
member like a loose file — own upload row, FR-I9 raw
storage, FR-I12 dedup, FR-I10 staleness, FR-I4 owner isolation — in the order
above, and answers one result per member. It inflates one member at a time, so
peak memory on the memory-capped API container is one member, not the zip. A
member is classified and parsed in one go; a waypoint file is passed over in
the first round and read in the second. Loose `.gpx` files still go one by
one through `POST /gpx/upload`. Across the batch, units holding a cache file
(a zip or a loose file) go before waypoint-only units. A failed member or file
doesn't stop the batch.

*Added 2026-12-27.* Reaching the **hourly limit** does stop a batch
([FR-I25](../requirements/ingest.md)): the files after it would be refused too.
The answer says when to go on, and the user can then import the same files
again, because the ones already imported are skipped. A zip that was begun is
finished first.

*Revised 2026-12-02.* The first cut unzipped in the browser and uploaded each
member as plain GPX. PQ XML compresses ~5–10×, so on mobile data that
multiplied the transfer; sending the zip keeps the compressed bytes on the
wire. Parallel uploads were considered and rejected: the API parses on one
thread, overlapping PQs would contend for the same cache rows in concurrent
transactions (deadlock → a failed file), and on a phone they share one uplink.
Since 2026-12-27 the server keeps to this itself: one upload at a time per
account (FR-I25).

**Timing.** Each ingest logs one line with its phases
(`gpx ingest file=… read= store= upsert= statistics= stale= finish= total=`, and
`gpx zip … open= files= total=` per zip; `read` includes waiting for a turn); nginx logs `rt` (whole request)
and `urt` (api time) per request, so `rt − urt` is the upload transfer.

### 2. Web Share Target, staged by the service worker

- The manifest declares
  `share_target: { action: "/share-target", method: "POST", enctype: "multipart/form-data", params: { files: [{ name: "files", accept: [...] }] } }`
  with `.gpx`, `.zip`, `application/gpx+xml`, `application/zip` and
  `application/x-zip-compressed`. Android often labels `.gpx` as
  `application/octet-stream`; it's added only if device testing shows GCTP
  missing from the share sheet for `.gpx`. Classification makes it safe: other
  files get a clear message and nothing is uploaded.
- We keep `generateSW` (as in ADR-0032) and add `workbox.importScripts` for a
  small plain-JS `share-target-sw.js`. Its `fetch` listener handles only
  `POST /share-target`: it reads the `formData()`, puts each file in the
  **`shared-files`** Cache under `/_shared/<batchId>/<i>/<name>` and answers
  `303 → /?share=<batchId>`. Workbox's router never matches a POST, so the
  two don't conflict. Migrating to `injectManifest` would mean re-implementing the
  offline caching and the `navigateFallback` denylist by hand, which is exactly
  the incident surface ADR-0029 warns about.
- The planner (`/`) opens a **review dialog** for the staged batch: one row per
  file (name, kind, size, rough cache count), the batch options,
  **Import** / **Cancel**, and a **"Skip this review next time"** checkbox. With
  skip on (kept in the browser for the account), shares import straight away with default options;
  the dialog then only shows the results. A toggle under Upload options turns the
  review back on. Ticking "skip" on the review screen applies to the next share,
  not the one on screen.
- The dialog looks in Cache Storage on every planner load, not only when
  `?share=` is present, so a share made before a reload isn't lost. A share made
  **offline** waits for connectivity. Import-then-Done or Cancel deletes the
  batch; if a file failed, "Try again" keeps it. Batches older than 24 h are
  swept on load. A share belongs to the account signed in at the time. One made
  while signed out isn't kept: the person signs in and shares again.
- Normal auth and CSRF apply, because the upload is an ordinary in-app fetch. The
  share POST never reaches the API.

### 3. Fallbacks and traps (ADR-0029)

- **SW not controlling** (first launch after install, or a SW unregistered by a
  reconnect flow): the POST reaches the web server. nginx answers
  `location = /share-target` with a relative `303 → /?share=failed`, and the app
  explains "open the app once, then share again". `/share-target` is also on the
  SW `navigateFallbackDenylist`, so a GET of it reaches that fallback too.
- `share-target-sw.js` is a stable-named asset: served `no-cache`, never
  `immutable`. Browsers byte-check imported scripts on SW update, so a stable
  name is fine.
- Any flow that clears caches must keep `shared-files`, or it drops a pending
  share. Signing out or a change of account removes it on purpose. (The Access
  reconnect gate only unregisters the SW; Cache Storage survives that.)
- The config (manifest `share_target`, denylist, `importScripts` name) lives in
  `src/lib/pwa-config.ts` so tests lock it alongside the nginx locations; the SW
  script itself is tested by running it in a fake SW global.

### 4. Pocket Queries deeplink

The upload screen (and, per [ADR-0049](0049-import-panel-and-data-freshness.md), the *Your caches* panel) link to
`https://www.geocaching.com/pocket/` (new tab). It's a plain link the user taps;
GCTP doesn't access geocaching.com. From there the PQ downloads, and the user
shares it back. The URL lives in one shared constant.

In the installed Android app the link opens an in-app Chrome tab whose only
way back is the ✕ (the back button walks the geocaching.com history first), and
a web app can't see the Downloads folder. So the round trip is made explicit
instead of automatic:

- The link text says what happens ("download it, then tap ✕ to come back" in
  the installed app).
- Tapping it stores a timestamp (localStorage, so it survives Android killing
  the app meanwhile). When the page goes hidden and visible again within
  30 minutes, or the app starts within that window, a **"Back from
  geocaching.com?"** card offers **Choose file** / **Not now**.
- **Choose file** opens the system picker (Android starts in Recent/Downloads,
  so the fresh zip is on top). The picked files are staged in the same
  `shared-files` cache as a share and announced with a window event, so they go
  through the same review dialog and skip-review setting.

Rejected: forcing the full Chrome app with an Android `intent://` link (the user
then switches apps via recents, and the URL scheme is Android-only and brittle).

## Consequences

- **Platform support:** a Chrome-installed WebAPK on Android (and ChromeOS).
  Not iOS (no Web Share Target), not Edge for Android (its install is a
  shortcut, not a WebAPK, per ADR-0032), not desktop Windows/macOS. Desktop uses
  the dropzone, which gains multi-file and zip support.
- An installed WebAPK picks up the new `share_target` only after Chrome's
  periodic manifest update; reinstalling is faster.
- New runtime dependency `fflate` (MIT, small; only the unzip subset is used)
  in `@gctp/shared`, so both the web bundle and the API carry it.
- One new authenticated endpoint, `POST /gpx/upload-zip`; `POST /gpx/upload`
  is unchanged. The API now has a decompression surface, bounded by the shared
  limits on declared sizes plus fflate never inflating past a member's declared
  size.
- `GpxUploadResult` / `GpxZipUploadResult` are zod schemas in
  `@gctp/shared/gpx` (they were hand-copied in the api and web before).

## Alternatives considered

- **Unzip in the browser, upload plain GPX** (the first cut). Replaced: it
  multiplied the mobile upload by the zip's compression ratio.
- **gzip each GPX in the browser** (`Content-Encoding` or `.gpx.gz`). Same
  transfer win, but the user's files are already zips; sending them as-is
  needs no re-compression on the phone.
- **`injectManifest` with a TypeScript SW.** Rejected: ADR-0032's reasoning
  still holds; the share handler is ~40 lines and fits `importScripts`.
- **Share POST straight to the API.** Rejected: an OS-initiated POST
  navigation carries no CSRF token and its cookie behaviour is
  browser-dependent, it fails offline, and on an edge-protected deployment it
  can hit a login redirect instead of the API.
