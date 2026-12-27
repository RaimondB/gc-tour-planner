---
name: test-levels
description: Decision guide for testing gc-tour-planner at the right level (unit / integration / e2e), and the rule that every bug is reproduced by an automated test BEFORE it is fixed, which then stays as its regression test. Use when writing or choosing tests, or as the FIRST step when a bug is reported.
---

# Testing levels for gc-tour-planner

Pick the **lowest** level that faithfully exercises the code. Lower = faster,
more deterministic, more precise about the cause. Don't climb a level for
"realism" a lower one already gives you. Authoritative policy:
[docs/sdlc/testing.md](../../../docs/sdlc/testing.md).

## Decision tree

1. **Is the logic pure** (no DB, network, clock, filesystem)? → **Unit test.**
   - GPX parsing, TSP, clustering, scoring, marginal-trim, filter/SQL *builders*,
     zod-derived helpers, geometry/formula helpers (e.g. `cluster-growth`).
   - vitest in `packages/shared` and `apps/web`; co-locate as `*.spec.ts` /
     `*.test.ts` next to the source.
   - If the buggy logic is buried in a big component/service, **extract it** to a
     pure function and test that. Extraction is part of the fix.

2. **Does it touch SQL / PostGIS / the routing cache?** → **Integration test.**
   - `apps/api/test/integration/`, real PostGIS via Testcontainers: one server
     per run, and `startPostgres()` gives each file a fresh, migrated database.
     A test that changes something server-wide (a login) uses
     `startOwnPostgres()`. **Never mock the DB** (hard rule — CLAUDE.md). Use
     fakes only for the queue / compute pool / OSRM (`FakeOsrmClient`).
   - The tests in a file run in a random order: one that writes data starts with
     its own user (`makeUser()`), and each proves its point without another test.
   - Run: `pnpm --filter @gctp/api test:integration` (needs Docker); add a
     file's path to run only that file. CI runs it on merge to `main`, not every
     PR — run it before cutting a UAT version.

3. **Is it a real user flow across the API↔web boundary** (upload → filter →
   discover → plan → save), or a MapLibre/runtime regression typecheck can't
   see? → **E2E (Playwright).**
   - `apps/web/e2e/`, against the dev stack (`pnpm dev`, dev-login bypass,
     `VITE_E2E=1`). Before a push, run the
     [affected specs](../../../docs/sdlc/testing.md#affected-browser-tests);
     `pnpm verify` has none. GitHub runs all of them on every PR that changes
     more than Markdown, against a fake OSRM (straight lines, ADR-0041) — so
     assert the flow, never real-road routing details.
   - Slow + flaky-prone. Last resort. To read map/React internals, build with
     `VITE_E2E=1` and use `window.__gctp` (see below) — don't add ad-hoc hooks.

## Every bug: reproduce first, then fix — the repro stays as the test

Non-negotiable order: **repro → red → fix → green → commit both.**

1. Write the reproduction as a real test at the lowest level that captures the
   bug (tree above) and run it on the unfixed code. It must fail on the
   *symptom the user reported*. Use their data shape where it matters (copy the
   affected tour/caches into the dev DB) and bake it into the fixture.
2. Fix; the same test goes green.
3. The repro is committed as the regression test — an exploratory script that
   found the cause is ported into `apps/web/e2e/` or pushed down a level.
4. If the fix came first, run a negative control: revert only the fix, see the
   test fail, restore.
5. In the PR, name the test and paste its red failure line.

- **Two code paths drifted apart** (client vs server, two callers of one rule)?
  Single-source the rule, then test the shared unit — kills the class, not just
  the instance. *Example:* the boundary-halo render bug was the web map fetch
  radius disagreeing with the API discovery-pool radius; the fix put the formula
  in `Tours.clusterPoolRadiusMeters` and the regression tests pin that one
  function (`packages/shared/.../cluster-growth.spec.ts`) plus the web
  cache-union helper — no e2e needed.
- Resist "it's too small to test." Small bugs recur the most.

## E2E test helpers — `VITE_E2E`

Playwright can't see WebGL markers or React state. The app exposes ONE
env-gated surface: `apps/web/src/lib/test-helpers.ts`. In a **dev-mode** build
with `VITE_E2E` set, helpers live under `window.__gctp` (e.g. `window.__gctp.map`
→ the live MapLibre map, for `getSource(id).serialize().data.features`
assertions). Run e2e against a dev server: `VITE_E2E=1 pnpm --filter @gctp/web
dev`. Extend that module (don't sprinkle `window.__x`), and document each handle.

**Production-safe by construction.** The gate is `import.meta.env.DEV &&
VITE_E2E` (both compile-time literals), so every `vite build` folds it to
`false` and esbuild strips the helper from the bundle — even if `VITE_E2E=1`
leaks into a prod build. Verify with `grep __gctp apps/web/dist/**/*.js` (empty).

## Flaky e2e: a suspected bug, not noise

A test that fails now and then is a race. Often it is in the app, not the test:
the settings panel once took focus back on every re-render, so a key press
sometimes went nowhere — it only showed as a "flaky" phone e2e. On GitHub a test that passes only on the
retry makes the run red. Don't just run it again:

- Reproduce the failure rate: `pnpm --filter @gctp/web test:e2e <spec> -g "<name>" --repeat-each 10 --retries 0 --trace off`.
- Read Playwright's wait log: "not enabled" and "not stable" point to different
  causes. Log the element's state at the moment of failure, then find out why it is in that state.
- Fix the cause and pin it with a unit test where possible (seen red first); the e2e then stops flaking.

Playwright traps seen here:

- `page.waitForFunction` with an **async** predicate resolves after one
  evaluation even when it returns `false`. Use
  `await expect.poll(() => page.evaluate(async () => …)).toBe(true)`.
- Two controls with the same name (a map button and a panel button) fail
  strict mode: scope the locator to its region (`page.locator(".command-panel")`).
- Take `test` and `expect` from `e2e/account.ts`, not from Playwright: each test
  gets an account of its own, deleted after it, so write no clean-up. Tests may
  share base data they only read; what one test changes, no other test reads or
  changes, in any order. A unit test checks the import and lists the exceptions.
- Data that belongs to no account (region requests) has one spec that writes it,
  and that spec removes it again, also when it fails.
- An API call outside the page (`page.request`, `request`) has the test's
  session, so a change needs the CSRF token: use `apiOutsidePage`
  (`e2e/saved-tours.ts`).
- A test that only needs caches imports them with `importBeforeOpening`; the
  panel costs seconds. Fails only on a busy machine? Pin the run and a few busy
  processes to the same cores (`taskset`), and time the steps before raising a limit.

## Checklist before opening the PR

- [ ] New/changed pure logic has unit tests covering edge cases (target 90 %+).
- [ ] New SQL/spatial shape has an integration test against real PostGIS.
- [ ] Bug fix? The repro test was written first, seen red on the pre-fix code
      (failure line in the PR), and is committed as the regression test.
- [ ] No DB mocks. No `.skip()` without an `xfail` reason + tracking issue.
- [ ] Docs synced if behaviour/requirement/env-knob changed (docs-policy).
