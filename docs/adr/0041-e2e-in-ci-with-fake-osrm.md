# ADR-0041 — The full e2e run is in CI, on every PR with more than Markdown, against a fake OSRM

- **Status:** Accepted
- **Date:** 2026-11-30; decisions 1, 4 and 5 amended 2026-12-26, decision 1 again 2026-12-29, decision 5 again 2026-12-31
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
   suite on every push to a PR into `main` **that changes more than Markdown**
   (`paths-ignore: ["**/*.md"]`).
   - `pnpm land` refuses a PR without a green run, unless every changed file,
     also under its old name, is Markdown. A test keeps that rule and the
     workflow's the same.
   - A test that fails and passes on the retry makes the run red
     (`failOnFlakyTests`). The retry stays: it records the trace, and tells
     flaky from broken.
   - It doesn't run again on `main`: a PR lands only when it is up to date with
     `main`, so the PR's run tested the same files.
   - `concurrency: cancel-in-progress` cancels a stale run when a newer push
     lands. The jobs with a browser are pinned to `ubuntu-24.04` (Playwright 1.60
     can't install Chromium on 26.04).
   - The tests are divided over two jobs, each with its own machine and database
     and two browsers at a time. Playwright divides them by spec file, so each
     test runs exactly once. A last job, `e2e`, passes only when both did, so
     `pnpm land` still waits for one check with that name.

   **Amended 2026-12-26.** Before, it ran only when an interface between
   components or the deployment changed, by a list of paths, and also on `main`.

   **Amended 2026-12-29.** Before, one job ran all tests one at a time. With 144
   tests that took 17 to 22 minutes.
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
5. **Locally only the affected browser tests.** Before the first push, and
   after a later change to the code, the builder runs the specs that go through
   what changed ([testing.md](../sdlc/testing.md#affected-browser-tests)). After taking in
   `main` later,
   [less is needed](../sdlc/branching-and-prs.md#what-to-test-after-taking-in-main).
   `pnpm verify` has
   no browser tests. Each push still costs a full run on GitHub, so commits are
   batched — no push-fix-push loops on an open PR. The dev stack uses the real
   (shared) OSRM, so a change to routing or planning also runs the map, cluster
   and plan spec locally, on real routes.

   **Amended 2026-12-26.** Before, every push that changed the app needed the
   full set locally first. That took a lock shared by all worktrees, so parallel
   work waited for it, and GitHub then often ran the same tests again.

   **Amended 2026-12-31.** Before, the affected tests ran locally before every
   push, also when only `main` had come in. GitHub runs the full set on that
   version anyway.

## Consequences

- E2E regressions show up on the PR that causes them, also from a change inside
  one component (e.g. a map layer). No OSM downloads, no data cache,
  deterministic routes. A run is install + build + Chromium + suite, in parallel
  with `build`.
- **What it costs:** a wait of about 7 minutes per push (two runs on 2026-12-29:
  7m35s and 6m51s), on two machines, also for a PR that can't affect the app,
  such as one to a separate tool. A failure outside the affected specs is found only
  after the push, and then costs a second run. The merge now depends on GitHub's
  runners.
- **No full run on real routes is required any more.** What only real roads show
  can slip through to UAT, unless a locally run spec finds it.
- A bug that only reproduces with real road geometry can't be an e2e test in
  CI; reproduce it at the unit/integration level, or as a local e2e against the
  dev stack.
- E2E specs must not assert routing details (exact metres, leg alternatives)
  that only real OSRM produces.
- The workflow doesn't start for a PR with only Markdown, so it **must not be a
  required check** in branch protection: such a PR would wait forever. `pnpm land`
  requires it instead, and is the only way to merge.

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
- **Run on every PR push** (the first version did, for `apps/`, `packages/` and
  `infra/`): rejected at first, because most changes are inside one component and
  already covered lower down. **Chosen after all on 2026-12-26:** it replaces the
  full local run, so a PR gets one full run instead of one or two, and parallel
  work no longer waits for the shared lock. It leaves out only Markdown instead
  of listing folders, because a list can miss a file that matters.
- **Keep the full local run and run nothing extra on GitHub:** the evidence is
  then a pasted summary, which `pnpm land` can't check. Rejected.
- **Run only on ready-for-review or with an `e2e` label:** drafts get no
  signal and labels get forgotten. Rejected.
