# ADR-0059 — A tour's caches as geocaches on devices that take a GPX

- **Status:** Accepted
- **Date:** 2026-12-22
- **Deciders:** Raimond Brookman (owner)
- **Requirements:** [FR-D2.6](../requirements/devices.md) (the tour's caches as geocaches), [FR-D2.2](../requirements/devices.md) (native course)
- **Related:** [ADR-0043](0043-garmin-companion-app.md) (companion app, device API, relay limits), [ADR-0057](0057-found-status-source-and-tours-still-to-find.md) (found status)

## Context

A tour reaches a device as a native course (FR-D2.2): the route plus one
**course point** per cache, named with its GC code. The device's course
navigation alerts at each one. That is all a cache is on the device, and it
works badly:

- On an outdoor handheld a course point is a small text label on the map: hard
  to see, no type, no D/T, no size, and not in the device's geocache screens.
- No course-point type looks like a geocache. On a watch the type picks the
  icon; the owner chose the flag.

A handheld that takes a GPX download reads pocket-query-style waypoints as
**real geocaches**, as from a pocket query: type icon, D/T, size, its own
geocache list, its found / not found logging. A device app can fetch such a
file through the same relay it fetches the course with (Connect IQ:
`HTTP_RESPONSE_CONTENT_TYPE_GPX`). A watch without that support refuses the
download.

A spike on a Garmin outdoor handheld (made-up caches, 2026-12-22) showed:

- **Size:** a 60-cache file (~33 KB) passes the phone relay; a planned tour
  holds at most 50 caches.
- **Form:** the compact form is enough (code, name, type, size, D/T, found
  symbol); no descriptions, hints or logs are needed.
- **Types:** Traditional, Multi, Unknown, Letterbox, Earthcache and Virtual are
  kept; an entry typed **`Lab Cache` is dropped** (the rest of the file still
  loads); an Adventure Lab stage typed `Virtual Cache` shows. The device's own
  geocache type filter applies to these caches like any other.
- **The first file wins.** A GC code keeps the details and found state of the
  first file that brought it, also after a restart; later files only add new
  codes. A cache the device already holds from the official Geocaching data
  keeps **its** details (name, position, description, hint); our bare copy
  never overrides it, and the official sync keeps working.
- **Found:** a later file does not flip a cache to found; finding it on the
  device does.
- **Files pile up.** Each download is kept as its own file (no cap seen at
  60), listed in the device's geocache filter, where each can be switched off.
  The device app can't remove a file or its geocaches; only USB can.

## Decision

1. **A cache file next to the course.** `GET /device/v1/tours/:id/caches.gpx?p=<part>`
   answers the tour's caches as a compact pocket-query-style GPX 1.0
   (FR-D2.6). The course keeps its course points (watches, and alerts on a
   handheld).
2. **Contents:** per cache the code, name, type, size, D/T, found state
   (the user's found-source choice) and `available`/`archived`, at the
   location the course uses, in tour order. Nothing else: no descriptions,
   hints or logs — small, and no extra personal or copyrighted text on the
   device.
3. **Adventure Lab stages go as `Virtual Cache`**, because a handheld drops
   `Lab Cache`. Every other type goes as a pocket query spells it; a type we
   don't know as `Unknown Cache`.
4. **Parts of 50 caches** (`DEVICE_CACHE_PART`), so a tour is one file in
   practice and a larger one still fits the relay.
5. **Once per tour revision.** Because the first file wins and files pile up,
   a device app fetches a tour's file once per `rev`, after its course, and
   only with the user's consent (the Garmin app: a setting, default on). A
   changed tour brings its new caches; changes to caches the device already
   holds (corrected coordinates, a new name) reach it only after the old file
   is removed.
6. **A file name per tour.** The answer carries
   `Content-Disposition: attachment; filename="gctp-tour-<id>-<p>.gpx"`.
   Connect IQ can't name the stored file itself; if a device honours the
   header, a resend replaces the tour's file instead of adding one.

## Consequences

- On a handheld the tour's caches appear in its geocache screens with their
  type, D/T and size, and can be logged found there. Watches are unchanged
  (course points, now flags).
- Default on is safe for users who also sync official data: the official
  details always win on the device.
- Found state on the device is a snapshot of the first send; finds after
  that are the user's to log on the device (they usually do anyway).
- The device keeps every file until the user removes it (switch it off in
  the geocache filter, or delete it over USB). Device app docs say so.
- A self-hosted deployment needs nothing new: the file is plain GPX built in
  the API, unlike the FIT course (no course service).

## Alternatives considered

- **Course points only** (as before): no geocache UI on a handheld, the
  reason for this change.
- **App-owned waypoints** (Connect IQ can save waypoints it can later
  remove): plain waypoints, not geocaches — no type, D/T or found state.
- **The full pocket query entry** (description, hint, logs): GCTP doesn't keep
  most of it, the files would grow past the relay limit, and the official
  data wins on the device anyway.
- **Default off:** would have been needed if our copy replaced official data;
  the spike showed it doesn't.
