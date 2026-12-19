# Routing — OSRM

Lives at `apps/api/src/routing/`.

- `getLeg(fromId, toId, profile='foot')` reads `route_legs`; on miss, calls `OSRM_URL/route/v1/foot/{from};{to}?overview=full&geometries=geojson` and persists.
- `getMatrix(ids[])` reads/writes `route_legs` pairwise; falls back to OSRM `/table/v1/foot/{coords}` for fresh full matrices when no rows are cached.
- Foot profile only at MVP. Other profiles deferred to post-MVP.

## Off-path stretches ([ADR-0051](../adr/0051-off-path-stretches.md))

OSRM joins each coordinate to the nearest mapped way and measures between the join points. `HttpOsrmClient` adds the rest back, using the join distances OSRM returns (`/table` `sources[i].distance` / `destinations[j].distance`, `/route` first and last `waypoints[k].distance`) — helpers in [off-path.ts](../../apps/api/src/routing/off-path.ts):

- **Distance + time:** each end's join distance is added (seconds at 1.4 m/s). When the two points are closer to each other than the sum of their join distances, the cell / leg is the straight line between them instead (not for `routeMulti`, whose middle points shape the route).
- **Geometry:** a leg gets the requested endpoint prepended / appended when it's ≥ 1 m off, and `offPath` lists those segments' vertex ranges (the straight-across case is one off-path segment). The planners copy `offPath` into `PlanLeg`; the co-located-stop leg is marked too.
- **Cache version:** `OsrmVersionService.getVersion()` returns the extract hash plus `ROUTE_RULES_REV` (`+offpath1`), so `route_legs` rows computed before this miss and are recomputed. Bump it whenever the API changes how OSRM answers become distances.

## Concurrency control

- **API → OSRM (inbound).** `HttpOsrmClient` ([apps/api/src/routing/osrm.client.ts](../../apps/api/src/routing/osrm.client.ts)) wraps every public method (`route`, `routeAlternatives`, `routeMulti`, `table`, `nearest`) in a global FIFO semaphore. At most `OSRM_MAX_CONCURRENCY` requests (default 8) are in flight; surplus queues. Singleton provider, so the counter is process-global, not per-controller. Stops bursty multi-user planner clicks from overwhelming the single-process `osrm-routed`. Each request times out after 30 s. `osrm-routed` closes a connection after 512 requests while its last response still says `Connection: keep-alive`, so a request sent next on that socket is reset ("other side closed"; under precompute load about 1 in 1,000 requests). The client therefore opens a new connection after `OSRM_REQUESTS_PER_CONNECTION` requests (default 500, through an undici dispatcher), and retries a request whose connection closed without answering once on a fresh connection; all OSRM calls are reads, so this is safe. Callers that need only some rows or columns of a `/table` pass `sources` / `destinations`: the walking graph and the walking precompute ask for the origin's row only (`sources: [0]`).
- **OSRM memory.** `osrm-routed --mmap` (`OSRM_MMAP`, default on, [ADR-0055](../adr/0055-osrm-mmap-and-clipped-regions.md)) serves the graph from its files; resident memory is the pages in use, which the kernel drops for quiet areas under pressure. `/table` timings are unchanged; a first query in an area not used before reads its pages from disk.
- **Connections waiting for a thread.** `osrm-routed` counts a connection's keep-alive (`--keepalive-timeout`) from accept, so with more requests in flight (`OSRM_MAX_CONCURRENCY`, 8) than threads (`OSRM_THREADS`, 4) and `/table` calls of several seconds, the queued ones were reset after its 5 s default. `OSRM_KEEPALIVE_TIMEOUT` (default 60) keeps them.
- **OSRM internal parallelism.** `osrm-routed --threads N` is set from `OSRM_THREADS` (default 4) in [infra/osrm/bootstrap.sh](../../infra/osrm/bootstrap.sh). host is 4C/8T; default keeps headroom for postgres + api. Raise for higher single-tenant throughput; lower if OSRM starves the rest of the stack.
- The two layers compose: under load, at most 8 requests in flight, served by 4 worker threads; extra requests queue inside OSRM rather than starve the API event loop.

## Bundled calls

- `tours.service.ts::getParkingOptions` issues ONE `/table` covering all parking candidates × all cluster caches, picks each parking's walking-nearest cache, then issues `/route` only for the survivors after fee/access/maxOptions filtering. Previously N parking candidates → N `routeAlternatives` calls.
- Pass-2 parking-trim issues ONE `/table` of `[parking, ...caches]` to compute parking-to-cache distances for `marginal-trim`'s endpoint eligibility check.
