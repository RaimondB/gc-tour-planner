# ADR-0061 — A second map, from OpenFreeMap, that the user saves with a tour

- **Status:** Accepted
- **Date:** 2026-12-28
- **Deciders:** Raimond Brookman (owner)
- **Related:** [FR-W9](../requirements/web-app.md), [ADR-0028](0028-pwa-installability-offline-and-native-share.md) (offline saved tours), [ADR-0029](0029-frontend-offline-resilience-caching-and-state.md) (offline rules), [ADR-0045](0045-privacy-policy-consent-and-data-deletion.md), [LICENSING.md §3.7](../LICENSING.md#37-tile-sources)

## Context

Offline, a tour shows its route, stops and the position, but after a restart no
streets. The tiles of the usual map can't be kept: OpenStreetMap's tile policy
forbids downloading them for offline use, and a deployment can choose another map
with its own terms.

[OpenFreeMap](https://openfreemap.org/tos/) allows it (terms read on 2026-12-28):
a user may save a map for offline use, up to 3,000 tiles and 50 MB, with at most
4 requests at a time, and with attribution.

## Decision

**There are two maps. Online the usual one, unchanged. Offline, when the user saved
it, one from OpenFreeMap with less detail.**

1. **Only when the user asks.** One button per tour. That is what the terms ask for,
   and nobody else's map area is sent to a third party.
2. **Vector tiles, zoom 6 to 14,** for the tour and 1 km around it. MapLibre draws
   the closer zooms from zoom 14. The limits of the terms are checked before and
   during the download (`features/saved-map/download-map.ts`).
3. **Stored in IndexedDB** (`gctp-maps`), under the account and the tour. The facts
   about a map and its tiles are two records, so that the panel can show the date and
   size without loading megabytes. One transaction writes both, and "saved" is shown
   only after it completed: a failed refresh leaves the old map whole.
4. **Laid over the usual map, not instead of it.** `setStyle` would take the route,
   the stops and the position off the map for a moment. So the saved map is a source
   with its own layers, below everything of ours, with an opaque background. A
   MapLibre protocol reads its tiles from memory.
5. **The style is ours to ship.** It is made from OpenFreeMap's Liberty style and is
   part of the app, with its symbols in `public/map-symbols/`. That folder has a
   version: a changed file gets a new folder, because browsers keep the old one. The
   letters are those of the map's own style, or the device's (ADR-0029).
6. **It goes when the tour or the account goes** (FR-W9). A tour missing from the list
   isn't proof: the map is only removed after the server answered 404 for that tour.

## Consequences

- **Positive.** Streets and paths in the field without a connection, and no change
  for who doesn't use it. No server, storage or job of ours.
- **Cost / risk.**
  - The saved map looks different from the usual one, so the panel says so.
  - The app is about 0.2 MB larger, for the style and its symbols.
  - A browser may clear the storage when space runs low. The app asks it not to
    (`navigator.storage.persist`). A cleared map shows as not saved.
  - The user's browser contacts OpenFreeMap, which sees the IP address and the area.
    The privacy page says so.
  - A deployment that limits outgoing connections with a Content Security Policy must
    allow `tiles.openfreemap.org`.

## Alternatives considered

- **OpenFreeMap online as well.** One map instead of two, but it changes the look and
  the detail of the map everybody uses today.
- **Keep the tiles of the usual map.** Forbidden by OpenStreetMap's policy.
- **Our own tile server.** No limits of others, but one more service to run, with a
  large import, for one button.
- **Save the map by itself with every tour.** Fills phones with maps nobody asked for,
  and the terms want the user to start each download.
- **The service worker's cache instead of IndexedDB.** Hundreds of loose answers per
  tour, without a way to replace them all at once.
