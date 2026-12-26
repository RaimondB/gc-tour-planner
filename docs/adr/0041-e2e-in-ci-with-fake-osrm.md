# ADR-0041 — E2E in CI for interface and deployment changes, against a fake OSRM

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

E2E needs the whole app: PostGIS, Valkey, the API and the web app with the e2e
helpers (`VITE_E2E`, dev mode only). Planning, replanning and saved-tour
footprints also call OSRM. The deployed OSRM builds a foot graph for the whole
Netherlands (~10 min, 5–6 GiB), far too heavy per PR.

A first version built a real OSRM graph from a small clipped extract and cached
it. It worked locally, but CI could not reliably fetch the OSM data: Geofabrik
refused connections from GitHub runners on most attempts, even with retries.

## Decision

1. **A separate `e2e` workflow** (`.github/workflows/e2e.yml`) runs the full
   suite on pushes to a PR into `main` (and to `main`) **only when an interface
   between components or the deployment changes** — the workflow's path list:
   - web ↔ api: `packages/shared/**` (wire schemas), `apps/web/src/lib/api.ts`,
     the `/health` connectivity probe;
   - api endpoints and request handling: `*.controller.ts`, `main.ts`,
     `app.module.ts`, `auth/**`;
   - api ↔ db / routing: `packages/db/migrations/**`, the OSRM HTTP client;
   - deployment: `infra/**`, `apps/web/vite.config.ts`, `pnpm-lock.yaml`;
   - the suite itself: `apps/web/e2e/**`, Playwright config, test helpers, and
     how it is started: `apps/web/package.json`, `scripts/e2e.sh`,
     `scripts/with-test-lock.sh`, `scripts/dev-slot.sh`, `scripts/lib/**`, and
     the workflow itself.

   Everything else (component internals, UI, planner logic) is left to the
   unit and integration levels, which should already catch it.
   `concurrency: cancel-in-progress` cancels a stale run when a newer push
   lands. The job is pinned to `ubuntu-24.04` (Playwright 1.60 can't install
   Chromium on 26.04).
2. **A fake OSRM over HTTP** (`infra/ci/fake-osrm.mjs`, zero dependencies)
   answers `/route`, `/table` and `/nearest` in OSRM's wire format with the
   same model as the integration tests' in-process `FakeOsrmClient`: straight
   lines, haversine × 1.3, 1.4 m/s, `/nearest` snaps to the input. The API's
   real OSRM HTTP client runs unchanged.
3. **E2E covers the integration points**, not routing quality: UI ↔ API ↔
   PostGIS ↔ the routing HTTP contract. Routing behaviour (trims, budgets,
   barriers, leg picking) is covered by unit tests and by integration tests
   against real PostGIS.
4. **Each test has its own account** (2026-12-26; before, all ran as the dev
   user). A test signs up through the API, and its account is deleted after it
   ([testing.md](../sdlc/testing.md#tests-dont-share-what-they-change)). The
   job still sets `AUTH_DEV_BYPASS=1` (never `NODE_ENV=production`, where the
   API refuses it) for the specs with made-up accounts (`fake-accounts.ts`):
   what those don't answer themselves goes to the API as the dev user
   ([ADR-0021](0021-auth-and-session-strategy.md), decision 4). It leaves
   `TURNSTILE_SECRET` unset, because a captcha would refuse the sign-ups, and
   serves the web app with Vite in dev mode, the only mode with the
   `window.__gctp` helpers.
5. **Local first.** Each push costs a full run, so the SDLC requires running
   `pnpm test:e2e` locally before pushing and batching commits — no
   push-fix-push loops on an open PR. Docs-only changes need only the docs-link
   check, and tools that affect neither the app nor how tests or the dev
   stack start skip e2e (2026-12-24,
   [testing.md](../sdlc/testing.md#which-checks-a-change-needs)). Locally the
   dev stack uses the real (shared) OSRM, so real routing still gets exercised
   before every push that changes the app.

## Consequences

- E2E regressions at component boundaries show up on the PR that causes
  them; a change inside one component (e.g. a map layer) doesn't run e2e in
  CI, so its bugs need unit/integration tests — the local `pnpm test:e2e`
  before every push that changes the app still exercises the flows. No external
  downloads, no data cache, deterministic routes. A run is install + build +
  Chromium + suite, in parallel with `build`.
- A bug that only reproduces with real road geometry can't be an e2e test in
  CI; reproduce it at the unit/integration level, or as a local e2e against the
  dev stack.
- E2E specs must not assert routing details (exact metres, leg alternatives)
  that only real OSRM produces.
- The workflow is path-filtered, so it **must not be a required check** in
  branch protection as-is: a PR that skips it would wait forever. Making it
  required means switching to an always-run job that decides inside the job.

## Alternatives considered

- **Real OSRM on a clipped, cached extract** (implemented first): real routing,
  but its cold path depends on Geofabrik, which blocked CI runners. A
  self-hosted copy of the extract (e.g. a release asset) would fix that at the
  cost of publishing and refreshing OSM data. Rejected in favour of keeping e2e
  on integration points.
- **The full Netherlands graph, cached:** ~1.5 GB cache entries and a 10-minute
  rebuild on every miss. Rejected for weight.
- **An env switch to an in-process fake inside the API:** puts test code in the
  production app and bypasses the real HTTP client. Rejected.
- **Run on every PR push touching `apps/`/`packages/`/`infra/`** (the first
  version): broad, but most changes are component-internal and already
  covered lower down. Narrowed to interfaces + deployment.
- **Run only on ready-for-review or with an `e2e` label:** drafts get no
  signal and labels get forgotten. Rejected.
