# Requirements — Web app / PWA

Installability and platform-integration requirements for the web client. The app
is a Progressive Web App: installable to a phone home screen, launching
standalone, with native share and offline access to already-viewed saved tours.
See [design/frontend.md](../design/frontend.md) and
[ADR-0028](../adr/0028-pwa-installability-offline-and-native-share.md).

- **FR-W1 (installable PWA).** The app ships a web manifest (name, icons incl. a
  maskable variant, `theme_color`, `display: standalone`, `start_url: /`) and a
  service worker that precaches the app shell (without the pictures of the
  welcome page, which need a connection), so a supporting browser offers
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
  (`GET /tours`, `GET /tours/:id`, `GET /tours/:id/preview`) network-first;
  tour data and GPX are built client-side from the stored plan, and the GPX
  download itself is SW-mediated (FR-W2), so neither needs the network.
  The **tiles of the usual map are deliberately not cached** (OSM's tile policy
  forbids downloading tiles for offline use); the user can save a separate map of
  a tour (FR-W9). Offline the live map stays: the
  route, the stops and the position are drawn from the device, over the parts of
  the background that the browser still has. They don't wait for the background,
  so they also show on a connection too weak to load it. When the map's letters
  take over 5 seconds, the device draws its own. After a restart the background can be
  plain. That also holds when a deployment's own map style can't be loaded: the
  map then starts on a plain one, and gets its own back once online. A tour never
  opened online does not render offline. The offline bar says: "You’re offline.
  You can open your tours and mark finds, but not plan." The
  session probe `GET /auth/me` is cached **network-first** so an offline launch
  keeps the last-known user and reaches the cached tours, instead of bouncing to
  a login that can't complete offline. The stored answer only opens the app: the
  server is asked again until it answers. [ADR-0028]
- **FR-W4 (map snapshot).** On save, the client captures a WebP snapshot of the
  tour's map (basemap + route overlay) and uploads it (`PUT /tours/:id/preview`,
  owner-scoped, ≤512 KB). It is the **thumbnail** in the My Tours list, and only
  that: it no longer replaces the map offline (FR-W3). Offline is determined by an
  **authoritative connectivity probe**
  (`GET /api/health`, a `NetworkOnly` endpoint the SW won't answer from cache) —
  not the unreliable `navigator.onLine`
  and not tile-render success (a cached tile is indistinguishable from being
  online). A short drop shows nothing:
  - **Offline after three failed checks in a row.** That is about 10 seconds
    after switching to flight mode, up to 35 seconds after the signal dies
    without the device noticing, and about 15 seconds when the app starts with
    such a signal. Any answer, also an error of the server, ends the count. Only
    an app that starts while the device reports no network is offline at once.
  - **When it checks.** Every 20 seconds; every 5 seconds after a failed check
    and while offline; 5 seconds after a sign-out that got no answer (FR-P6);
    and at once when the browser reports a change or the map's background fails
    to load. Coming back to the app starts the count again,
    and what it said before stays until that check is done. Nothing is checked
    while the app is hidden.
  - **During the count** the buttons stay on. When the device reports no network, a
    save or delete then fails at once with a message and is never sent later by
    itself; only finds wait and are sent (FR-W8). When the signal dies without the
    device noticing, the request stays open. The changes in My Tours are given up
    after 15 seconds ([FR-P2.3](persistence-sharing.md)); other changes wait until
    the browser gives up.
  - **Back online** shows at the first good check, so within about 5 seconds.
    What couldn't be loaded meanwhile is loaded again, also after a drop too
    short to show.

  As an OSM-derived Produced Work the snapshot carries OSM attribution
  when displayed. A snapshot shows one route: when a tour gets a new route the
  server drops it in the same update; a rename or a share keeps it. None is
  made while the map shows another route than the saved one, such as after a
  replan or opening another tour during the save. A tour without a
  snapshot gets one on the next online open. Capture is best-effort: it requires
  the tile host to send CORS headers (else the WebGL canvas is tainted and
  capture is skipped), it is skipped when the background doesn't arrive in time,
  and it never blocks the save. [ADR-0028]
- **FR-W5 (location awareness & follow-mode navigation).** Opt-in current-location
  support ([ADR-0037](../adr/0037-location-awareness-and-follow-mode.md)). A
  "locate me" control turns on a live GPS watch and shows a "you are here" dot +
  accuracy ring on the map (planner **and** the public shared-tour view); the
  position is held only in memory and **never sent to the server**. The My Tours
  list shows each tour's **distance from the user** ("X km away") and offers a
  **Nearest-first sort** ([FR-P2.7](persistence-sharing.md)), computed
  client-side from the summary's `startPoint`, and a per-row **Navigate** that opens the device maps app to the tour start.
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
    - Replans pause. **Found** goes on the account's list of finds (FR-W8), like a mark anywhere else, so it is also sent when the walk has ended or the app was closed in between.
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

- **FR-W8 (marking finds, also without a connection) ([ADR-0029](../adr/0029-frontend-offline-resilience-caching-and-state.md)).** *Mark as found* and *Unmark as found* work online and offline.
  - **At once.** The cache fades, and the number still to find of the open tour changes, before anything is sent. The app sends the change by itself: right away when online, otherwise on connecting or on opening the app again. My Tours counts it once it is sent.
  - **What the user sees while a change waits,** offline or after sending failed:
    - in the cache window: "Not sent yet.";
    - at the top of the open tour's panel, under the distance and time: "1 change not sent yet.", "2 changes not sent yet.", counting that tour's caches.
  - **Taking it back.** A find that still waits can be unmarked. Unmarking an older find could remove an official one, so it needs a connection: the button is off, with "Unmarking needs a connection." The second tap of a quick double tap is ignored, so it doesn't take the find back.
  - **Sending failed while online.** The app tries again when the connection is back, also after a drop too short to show as offline (FR-W4), and every minute as long as it is open. A find the server refuses doesn't hold up the others. Only a cache the account no longer has is dropped, without a message.
  - **Waiting.** The changes wait on the device, for the account that made them, also after signing out or when the session has ended. Before sending, the app confirms with the server that this account is signed in. With two tabs open one of them sends it. When the app is closed while it sends a change, it can send that change again later; the server ends up with the user's last choice.
  - **The device can't store it,** because its storage is full or switched off. Online the change is sent all the same. Offline it doesn't count, and the window says "Not saved. Try again when you’re online." *Found* in an ad-hoc walk isn't refused: it counts and is sent later, as long as the app stays open. Closing the app, signing out or an ended session before that loses it.
  - **Counting official finds only** ([FR-I23](ingest.md)): the button is off. The choice is remembered on the device for the account, so that also holds after an offline restart.
  - **Details of a cache** aren't kept on the device: "Details need a connection."

- **FR-W9 (saving a tour's map) ([ADR-0061](../adr/0061-saved-map-for-offline-use.md)).** In the panel of an opened saved tour, and at each tour in My Tours, *Save map offline* keeps a real map of that tour on the device.
  - **Only on request.** Nothing is saved by itself, and no message asks for it. The button stays in the panel, also after *Follow on foot*, as long as the map isn't saved.
  - **The area** is the tour with its parking, and 1 km around them. The app first gets the tour from the server, so that a change made on another device counts, and keeps that copy for opening the tour offline. On a slow connection the service worker may give its stored copy.
  - **While saving:** "Saving map… 40%" with *Cancel*. One map at a time, in all tabs together; the next one says "Waiting to save…", with *Cancel*. Saving goes on when the user visits another page. A reload ends it and leaves nothing.
  - **Saved:** "Offline map · 6 MB · 24 Dec" with *Refresh* and *Remove*. Refreshing keeps the old map until the new one is complete. Saving never gives a tour two maps.
  - **When it doesn't work:**
    - "Saving failed." or "Refresh failed. The old map is still saved.", with *Retry*. Also when nothing arrives for 20 seconds.
    - "Not enough space on this device.", with *Retry*.
    - "This tour is too large to save its map." OpenFreeMap allows 3,000 tiles and 50 MB for one map. The button comes back when the tour gets shorter.
    - "The map doesn’t cover the whole tour." with *Refresh*, when the tour changed after saving.
  - **In My Tours** each tour has one line: *Save map offline*, "Waiting to save…" or "Saving map… 40%" with *Cancel*, or "✓ Offline map" with *Remove*. A failure has the same text as in the panel, and stays offline, without *Retry*. Offline, a tour without a map has no line. Size, date, *Refresh* and whether the map covers the whole tour are only in the panel. A second tap right after the first does nothing.
  - **Finding them:** *Show* in My Tours gets the choice "Offline map (3)" once a tour in the list has one. When none is left while it is chosen: "No tour has an offline map." After *Remove* the keyboard focus stays in the list.
  - **Offline** the saved map takes over by itself. Position, zoom, route and stops stay as they are. The panel says "Offline map, less detail", or "This tour has no offline map." Saving and refreshing are hidden. Removing asks first, also in My Tours: "Remove this offline map? Saving it again needs a connection." Back online the usual map returns.
  - **The map leaves the device** when the user removes it, deletes the tour, or signs out, when the session has ended, and when the account is deleted. The map of a tour made from a walk also goes when the user withdraws the consent for walks. A map that is still being saved in the same tab then stops, and nothing of it stays; one being saved in another tab goes the next time the app opens online. A tour deleted on another device loses its map the next time the app is online.
  - **Per account.** A saved map belongs to the account that saved it (FR-P6).

- **FR-W10 (what a link to the site shows).** Search engines, other sites and chat apps show for every page of the site:
  - **Title:** "GC Tour Planner: geocaching walks from a parking spot", also in the browser's tab. The installed app keeps its own short name.
  - **Description:** "Import your caches from geocaching.com and get a round trip from a parking spot. For your phone and computer."
  - **Picture:** a planned walk past invented caches, with the map's credit. Only where the deployment has set [its own address](../sdlc/release-and-deploy.md#the-picture-with-a-shared-link).
  - **A shared tour** ([FR-P3](persistence-sharing.md)) shows the same: nothing about the tour is visible before someone opens the link.

