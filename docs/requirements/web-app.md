# Requirements — Web app / PWA

Installability and platform-integration requirements for the web client. The app
is a Progressive Web App: installable to a phone home screen, launching
standalone, with native share and offline access to already-viewed saved tours.
See [design/frontend.md](../design/frontend.md) and
[ADR-0028](../adr/0028-pwa-installability-offline-and-native-share.md).

- **FR-W1 (installable PWA).** The app ships a web manifest (name, icons incl. a
  maskable variant, `theme_color`, `display: standalone`, `start_url: /`) and a
  service worker that precaches the app shell, so a supporting browser offers
  **Install** and the installed app launches standalone with its own home-screen
  icon. The app is **not** offline-capable for planning — discovery/planning need
  the live API + OSRM. A new deploy surfaces an unobtrusive **"update available —
  reload"** prompt (the `prompt` update strategy), never a silent mid-session
  swap; on mobile it is a full-width, safe-area-aware bottom bar rather than a
  centred pill. The running app polls for a newer service worker on an interval
  and on regaining focus, so the prompt appears live rather than only after a
  restart. Icons and manifest are self-hosted (no external CDN). An in-app
  **Install** affordance (driven by `beforeinstallprompt`, captured once above
  the router by `PwaInstallProvider`) offers installation directly, instead of
  relying solely on the browser's menu — a header button on desktop and an
  **"Install app" item in the hamburger menu** on mobile, surfaced as a menu
  entry rather than a toast so it never covers the map. It appears only once the
  browser reports installability and hides once the app is installed or already
  running standalone (and never appears on iOS, where install is Safari's Share →
  Add to Home Screen). [ADR-0028]
- **FR-W2 (reliable GPX download, incl. installed PWAs).** GPX export saves the
  file via a **service-worker-mediated download**: the client stages the GPX as a
  `Content-Disposition: attachment` response in a cache and a hidden iframe
  fetches it, so the file is saved with its filename. This is the only path that
  reliably saves a file inside Android "installed" PWAs — in-page anchor/blob
  `download` is silently swallowed there (notably Edge, whose install is a
  shortcut, not a true WebAPK), and it works **offline** (FR-W3). Because the
  installed PWA has no download shelf and Edge surfaces the OS download
  notification only in the shade, the app shows an **in-app confirmation toast**
  naming the saved file as the immediate feedback (the file is opened from the
  shade notification or a file manager — no web API can open the "open with"
  chooser for a `.gpx`). Filenames follow a short, recognisable convention
  (`gctp-[place-]<km>km-<n>c-<MonDD>-<mode>.gpx`). It falls back to the anchor
  download when no SW controls the page (first load, unsupported browser, dev). Web Share is **not** used: Chromium's allowlist
  rejects `.gpx`/`application/gpx+xml` outright (extension **and** MIME), so a
  real `.gpx` can never go through the share sheet.
  ([lib/gpx-download.ts](../../apps/web/src/lib/gpx-download.ts),
  [lib/sw-download.ts](../../apps/web/src/lib/sw-download.ts)) [ADR-0032]
- **FR-W3 (offline saved tours).** A saved tour that has been opened online while
  installed is viewable **offline** — route, pins, parking, totals — and
  exports GPX offline. The service worker caches the saved-tour reads
  (`GET /tours`, `GET /tours/:id`, `GET /tours/:id/preview`) stale-while-revalidate;
  tour data and GPX are built client-side from the stored plan, and the GPX
  download itself is SW-mediated (FR-W2), so neither needs the network. Map **tiles are deliberately not cached** (OSM's tile policy
  forbids downloading tiles for offline use): when basemap tiles can't load, the
  app shows the tour's stored snapshot (FR-W4) instead of the live map; when
  tiles do load (online, or from the browser's normal HTTP cache) the live,
  pannable map is shown. A tour never opened online does not render offline. The
  session probe `GET /auth/me` is cached **network-first** so an offline launch
  keeps the last-known user and reaches the cached tours, instead of bouncing to
  a login that can't complete offline. The stored answer only opens the app: the
  server is asked again until it answers. [ADR-0028]
- **FR-W4 (map snapshot).** On save, the client captures a WebP snapshot of the
  tour's map (basemap + route overlay) and uploads it (`PUT /tours/:id/preview`,
  owner-scoped, ≤512 KB). It serves two purposes: the **thumbnail** in the My
  Tours list, and the **offline fallback** shown in place of the live map when
  offline. Offline is determined by an **authoritative connectivity probe**
  (`GET /api/health`, a `NetworkOnly` endpoint the SW won't answer from cache),
  re-checked on the browser online/offline events, on tab focus, periodically,
  and immediately when basemap tiles fail — not the unreliable `navigator.onLine`
  and not tile-render success (a cached tile is indistinguishable from being
  online). As an OSM-derived Produced Work the snapshot carries OSM attribution
  when displayed. Tours saved before this feature backfill their snapshot on the
  next online open. Capture is best-effort: it requires the tile host to send
  CORS headers (else the WebGL canvas is tainted and capture is skipped) and
  never blocks the save. [ADR-0028]
- **FR-W5 (location awareness & follow-mode navigation).** Opt-in current-location
  support ([ADR-0037](../adr/0037-location-awareness-and-follow-mode.md)). A
  "locate me" control turns on a live GPS watch and shows a "you are here" dot +
  accuracy ring on the map (planner **and** the public shared-tour view); the
  position is held only in memory and **never sent to the server**. The My Tours
  list shows each tour's **distance from the user** ("X km away") and offers a
  **Nearest-first sort**, computed client-side from the summary's `startPoint`,
  and a per-row **Navigate** that opens the device maps app to the tour start.
  **Follow mode**: with a tour open and location on, the planner shows the distance
  to the **next stop** in plan order, auto-advances when within ~30 m, highlights
  the target stop, and a per-stop **Navigate** hands the actual walking directions
  to the phone's maps app (gctp is not a turn-by-turn engine). Geolocation is
  opt-in, battery-aware (paused while the tab is hidden), works offline, and
  degrades cleanly when permission is denied/unavailable.
- **FR-W6 (ad-hoc walk field mode, [FR-T18](tour-planning.md), [ADR-0040](../adr/0040-ad-hoc-walk-planning.md)).**
  - **Start.** A **Walk** button on the map opens the start form:
    - route profile (the last one used is remembered);
    - how long you have (duration chips, or a "back by" time);
    - **start from**: where you are now (default), a point tapped on the map, or the open tour's parking;
    - **end at**: back where you start (default), or explicitly somewhere else (same three choices).

    Starting needs a connection, and location when "where I am now" is used.
  - **Starting somewhere else.** With a start point away from you (more than 150 m), the walk is planned **from that point**.
    - The panel shows "Not started yet", directions to the start (driving), and **Start walking now**.
    - With a duration, the clock only starts when you reach the start point. A back-by time stays fixed.
    - Once you're there, replans follow your live position.
  - **Walk and planner.** **Planner** switches the panel back to the cluster planner while the walk keeps running. A **Back to walk** button on the map returns to it. **End walk** stops it.
  - **During the walk.** The command panel switches to Walk mode, hiding the planner's journey.
    - **Deadline guard,** always visible: *leave the last cache by HH:MM · 1 h 5 min spare*. It turns amber under 15 min spare, and red ("Head back now") once walking straight home is due.
    - **Next stop:** its distance and planned arrival, with a **Navigate** button that asks the phone's maps app for **walking** directions.
    - **At a cache.** Within ~30 m of a planned stop, the panel offers **Found / DNF / Skip**.
    - **The route ahead,** with arrival times. **Go here next** is available on any stop and in the cache popup. If that stop can't fit, a confirmation shows how late it makes you.
    - **Replan and Head back** buttons, and a log of what's been done.
    - **On the map:** the walk path, numbered stops, gray done stops, the return point "R", and a ring on the next stop.
  - **Replans** happen after each Found / DNF / Skip / Go here next, and automatically every few minutes or when the walker leaves the planned path (debounced; poor GPS fixes are ignored). Pace and time-at-cache are calibrated from the walk itself and sent with each replan.
    - **After a failed replan** the last route stays and the app tries again by itself: after 20 s, then 40 s, then every minute. A success, a new walk or coming back online ends that wait, and the user's own taps don't wait.
    - **After "too often" (429)** no replan is sent for a minute, or longer if the server asks for it, up to three. The next account on the same device doesn't wait. Taps are recorded at once and sent as one replan when that time is over.
  - **Resume and privacy.**
    - The whole walk is stored on the device (IndexedDB, written on every action). A reload, a killed PWA or a phone restart resumes it.
    - Signing out ends it. So does signing in with another account, when the walk was started by someone else.
    - The position is sent only in replan requests ([ADR-0037 amendment](../adr/0037-location-awareness-and-follow-mode.md)).
  - **Offline.**
    - The last route stays, and the deadline guard runs on-device (straight-line × 1.3 at the profile pace, never faster).
    - Replans pause, and **Found is queued** and sent when back online.
    - That holds after the walk has ended too, by **End walk**, saving or signing out, and when the app was closed in between. The finds wait on the device and are sent only for the account that logged them, the next time it is signed in and online (on reconnecting or opening the app).
    - A find the server didn't take is tried again the next time. Only a cache the account no longer has is dropped without a message.
    - Before sending or dropping a find, the app confirms with the server that the account that logged it is signed in. Until then the find waits.
    - A walk stored by a version from before walks knew their account is hidden until the server confirms, online, that the signed-in account owns its caches. Then it goes on, with its finds.
  - **End.** **Save as tour & end** saves the caches actually visited along the walked GPS track as a normal saved tour; **End walk** discards it.
  - **Testing mode (admins).** Admin tools → *Simulate my location*.
    - While it's on, the position comes from map taps instead of GPS, so a walk can be tried from a desk: tap next to a stop to "arrive", tap elsewhere to go off-plan.
    - Follow mode and nearby tours use the simulated position too.
    - A purple banner on the map shows the mode is on and has a **Stop** button.
    - It's device-only and kept across reloads until stopped.

- **FR-W7 (import freshness reminder) — replaced by the in-context freshness
  signal of [FR-I22](ingest.md) ([ADR-0049](../adr/0049-import-panel-and-data-freshness.md)).**
  The planned app-open pop-up ("your last import was 9 days ago") was dropped
  before it was built: it interrupted on open and judged the latest import, not
  the area being planned. Stale data is now signalled in *Find caches* and
  *Pick a cluster* for the area itself, with the way to update.

