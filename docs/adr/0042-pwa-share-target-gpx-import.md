# ADR-0042 — PWA share-target import of GPX / Pocket Query zips

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Raimond Brookman (owner)
- **Related:** [ADR-0028](0028-pwa-installability-offline-and-native-share.md) (PWA install), [ADR-0029](0029-frontend-offline-resilience-caching-and-state.md) (SW/offline/caching rules), [ADR-0032](0032-service-worker-mediated-gpx-download.md) (SW-staged Cache Storage pattern), skill [`frontend-pwa-offline`](../../.claude/skills/frontend-pwa-offline/SKILL.md), [FR-I21](../requirements/ingest.md), [FR-W6](../requirements/web-app.md)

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

### 1. Import batches, unzipped in the browser

One **import batch** is any mix of `.gpx`/`.xml` files and `.zip` files, from
the dropzone (now `multiple`) or a share. The client:

1. **Expands** each zip with [fflate](https://github.com/101arrowz/fflate)
   (MIT), keeping only `*.gpx` members and skipping directories and `__MACOSX/`.
   Zip-bomb limits: ≤ 20 members, each ≤ 64 MB uncompressed (the server's
   upload cap), ≤ 128 MB per batch, checked on both the declared size and the
   real output length.
2. **Classifies** each file by sniffing its first ~64 KB: *cache file*
   (`<groundspeak:cache`; Lab2Gpx Adventure Lab files are a cache file with the
   `lab2gpx` extension), *waypoint file* (a `<gpx>` with `<wpt>` but no cache
   elements, e.g. a PQ's `-wpts.gpx`), or *rejected* (not GPX, or no `<wpt>`).
   This only drives the UI (labels, order, an early "not a geocaching file"); the
   server parser stays the authority.
3. **Orders** cache files before waypoint files (by class; the `-wpts` name is
   only a tie-breaker). The server resolves a waypoint's parent against caches
   the user already owns, so caches-first means a fresh PQ's waypoints always
   find their parents.
4. **Uploads sequentially** through the existing `POST /gpx/upload`, one
   transaction per file, so FR-I3 upsert, FR-I10 staleness, FR-I12 dedup and
   FR-I4 owner isolation are unchanged. A failed file doesn't stop the batch;
   each file gets its own result row.

Unzipping in the browser rather than on the server keeps the API surface, its
limits and the multer path unchanged, keeps zip-bomb handling off the
memory-capped API container, and gives the dropzone and the share target one
code path. A server-side zip endpoint stays possible if a machine client
([ADR-0033](0033-machine-ingestion-api.md)) ever needs one.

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
  skip on (stored per device), shares import straight away with default options;
  the dialog then only shows the results. A toggle under Upload options turns the
  review back on. Ticking "skip" on the review screen applies to the next share,
  not the one on screen.
- The dialog looks in Cache Storage on every planner load, not only when
  `?share=` is present, so a share made while **logged out** (the auth redirect
  drops the query string) or before a reload isn't lost. A share made
  **offline** waits for connectivity. Import-then-Done or Cancel deletes the
  batch; if a file failed, "Try again" keeps it. Batches older than 24 h are
  swept on load.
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
  share. (The Access reconnect gate only unregisters the SW; Cache Storage
  survives that.)
- The config (manifest `share_target`, denylist, `importScripts` name) lives in
  `src/lib/pwa-config.ts` so tests lock it alongside the nginx locations; the SW
  script itself is tested by running it in a fake SW global.

### 4. Pocket Queries deeplink

The upload screen and the freshness reminder (FR-W6) link to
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
- New runtime dependency `fflate` (MIT, small; only the unzip subset is used),
  loaded only by the import path.
- Upload order now matters on the client; the server contract doesn't change.

## Alternatives considered

- **Server-side zip upload.** Rejected for now: adds a decompression surface to
  the API and duplicates the limit logic; the client already has the files.
- **`injectManifest` with a TypeScript SW.** Rejected: ADR-0032's reasoning
  still holds; the share handler is ~40 lines and fits `importScripts`.
- **Share POST straight to the API.** Rejected: an OS-initiated POST
  navigation carries no CSRF token and its cookie behaviour is
  browser-dependent, it fails offline, and on an edge-protected deployment it
  can hit a login redirect instead of the API.
