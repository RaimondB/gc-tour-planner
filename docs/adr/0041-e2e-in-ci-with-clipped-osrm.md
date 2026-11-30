# ADR-0041 — E2E on every PR push, routing on a clipped, cached OSRM extract

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Raimond Brookman (owner)
- **Related:** [ADR-0009](0009-osm2pgsql-replaces-overpass.md) (OSRM/OSM data pipeline), [ADR-0013](0013-walkable-cycleways-in-foot-profile.md) (foot profile); [testing.md](../sdlc/testing.md), [branching-and-prs.md](../sdlc/branching-and-prs.md).

## Context

The Playwright suite (`apps/web/e2e/`) only ran when someone remembered to run
it against their dev stack. It silently rotted: two smoke specs were broken from
#109 until 2026-11-30 because a settings disclosure was renamed. The
repro-first rule ([testing.md](../sdlc/testing.md#bugs-reproduce-first-then-fix))
turns user-flow bugs into e2e regression tests, which only protect anything if
they run on every change.

E2E needs the whole app: PostGIS, Valkey, the API, the web app with the e2e
helpers (`VITE_E2E`, dev mode only) — and **real walking routes**, because
planning, replanning and saved-tour footprints all go through OSRM. The
deployed OSRM builds a foot graph for the whole of the Netherlands: ~10 minutes
and 5–6 GiB peak. That is too heavy per PR.

## Decision

1. **A separate `e2e` workflow** (`.github/workflows/e2e.yml`) runs the full
   suite on **every push to a PR** into `main` that touches `apps/`,
   `packages/`, `infra/` or the workspace manifests, and on pushes to `main`.
   `concurrency: cancel-in-progress` cancels a stale run when a newer push
   lands.
2. **Real OSRM on a clipped extract.** `infra/ci/osrm-e2e-extract.sh` clips two
   ~6 km boxes — the e2e fixture areas — from Geofabrik province extracts with
   `osmium` and merges them (~14 MB). The project's own
   `infra/osrm/bootstrap.sh` + `foot-gctp.lua` build and serve it, exactly as
   in the compose stack; the graph builds in seconds.
3. **Cached.** The extract and built graph (~55 MB) live in `actions/cache`,
   keyed on the OSRM image digest and the hashes of the extract script (which
   holds the boxes), the foot profile and the bootstrap. A miss downloads
   ~300 MB from Geofabrik (patient retries — Geofabrik sometimes refuses CI
   connections) and rebuilds (~3 min); a hit restores in seconds. The cache is
   saved right after OSRM serves the graph, not at job end, so a later test
   failure doesn't discard a fresh build.
4. **Runs as the dev user.** The job sets `AUTH_DEV_BYPASS=1` (never
   `NODE_ENV=production`, where the API refuses it) and serves the web app with
   Vite in dev mode, the only mode with the `window.__gctp` helpers.
5. **Local first.** Each push costs a full run, so the SDLC requires running
   `pnpm test:e2e` locally before pushing and batching commits — no
   push-fix-push loops on an open PR.

## Consequences

- E2E regressions show up on the PR that causes them. A PR run adds ~5–8
  minutes (install, build, Chromium, suite) in parallel with `build`.
- **Fixtures must sit inside a box.** A spec with data elsewhere gets no routes;
  add a box to the extract script (the cache key picks it up).
- Geofabrik data changes daily but the cache pins whatever was fetched on the
  last miss. That is fine for regression tests; routes may differ slightly from
  UAT.
- The workflow is path-filtered, so it **must not be a required check** in
  branch protection as-is: a PR that skips it would wait forever. Making it
  required means switching to an always-run job that decides inside the job.
- OSM data (ODbL) is only processed inside the CI runner; nothing derived from
  it is committed or distributed.

## Alternatives considered

- **A fake OSRM HTTP stub** (straight lines × detour factor): fastest and
  offline, but no barriers, alternatives or real geometry, so routing-sensitive
  bugs would pass. Rejected.
- **The full Netherlands graph, cached:** ~1.5 GB cache entries and a 10-minute
  rebuild on every miss or image bump. Rejected for weight.
- **Run only on ready-for-review or with an `e2e` label:** fewer runs, but
  drafts get no signal and labels get forgotten. Rejected in favour of every
  push plus the local-first rule.
