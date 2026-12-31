# Testing

Three layers. Each catches what the others miss; don't substitute.

## Before every push: `pnpm verify`

`pnpm verify` ([scripts/verify.sh](../../scripts/verify.sh)) runs every local check: `format`, `lint`, `typecheck`, `build`, `unit`, `integration`, `licence` and `docs-link`. It keeps going after a failure, so one run shows everything, and ends with a summary to paste in the PR. It needs no running dev stack. Not in it:

- **The browser tests (e2e).** The full set runs [on GitHub](#the-full-set-runs-on-github). Before the push you run only the [affected ones](#affected-browser-tests).
- Two checks that only few changes need: `check:pwa-account` and `test:uat-command` ([below](#which-checks-a-change-needs)).

Using it:

- **Only some checks:** `pnpm verify lint unit`. Which checks a change needs: [below](#which-checks-a-change-needs). The summary lists the others as skipped and stays INCOMPLETE, with the line "every selected check passed" when they did.
- **A skipped check is not a pass.** The summary says PASS only when all eight ran and passed. A check is skipped when you didn't select it, or when something it needs is missing: Docker for `integration`, [lychee](https://lychee.cli.rs) for `docs-link`. When the change needs a check that was skipped, run it before the push, or stop and tell the owner why you can't. If the owner allows the skip, say so in the PR and again at the acceptance.
- **Exit code:** 0 all passed, 1 something failed, 2 incomplete (nothing failed, but a check was skipped or files changed during the run), 64 wrong arguments, 130 interrupted. Use Ctrl-C: a signal to only the pnpm process takes effect when the running check ends.
- **`licence` covers little:** `pnpm licenses:check` inspects only the root package, not the dependencies. Check the licence of a new or upgraded dependency by hand ([LICENSING.md](../LICENSING.md#2-hard-compatibility-rules)).
- **Fresh results:** `lint`, `typecheck`, `build` and `unit` ignore the turbo cache, which can replay an old pass when a file outside the package changed.
- `integration` waits for the [test lock](#e2e-tests--playwright) when another worktree has it. The waiting counts in its duration.

### Which checks a change needs

The bigger the impact, the more checks. When several rows apply, run the checks of all of them; when in doubt, take the heavier row.

| Change | Before the push |
|---|---|
| Docs only, including agent and skill files | `pnpm verify docs-link` |
| Tools that affect neither the app nor how tests or the dev stack start | the quick checks, plus the tool's own integration test if it has one |
| Web only | the quick checks and the [affected browser tests](#affected-browser-tests) |
| API or planner | `pnpm verify` and the affected browser tests |
| `packages/shared`, `packages/db`, auth (including device pairing), offline/PWA, privacy (which personal data is stored and why, who can see, share or delete it, `/privacy`), protection against misuse (such as request limits, input checks and security headers), dependencies, `infra/`, CI, test setup, build and lint configuration (`packages/config`, `turbo.json`, tsconfig), `pnpm dev` and its scripts, the tools for checks, pushes and merges (such as `scripts/verify.sh` and `scripts/land.mjs`), the UAT command (`scripts/uat.mjs`) | `pnpm verify` and the affected browser tests |

Quick checks: `pnpm verify format lint typecheck build unit licence docs-link`, about four minutes.

- **Accounts or the service worker:** also run `pnpm --filter @gctp/web check:pwa-account`, after a build. It checks with the real service worker, on a production build, that stored data belongs to the signed-in account. `pnpm verify` doesn't include it. It needs no dev stack.
- **The UAT command:** also run `pnpm --filter @gctp/api test:uat-command` when you change `scripts/uat.mjs`, `scripts/land.mjs` (which it asks whether a PR is ready), a file in `infra/` that the [`uat-command` workflow](../../.github/workflows/uat-command.yml) lists, or the test itself (`apps/api/test/uat-command/`, `apps/api/test/uat-stand-in.mjs`, `vitest.uat-command.config.ts`). It runs the real command on a small stack of its own, never on UAT, and takes a few minutes. It needs Docker, waits for the [test lock](#e2e-tests--playwright), and `pnpm verify` doesn't include it: paste its result in the PR too. For the other files in that list, such as the lockfile, the workflow's run on the PR is enough. The workflow also runs on every push to `main`.
- **Login, addresses that work without signing in or that a program calls, and the setup:** also run the [attack tests](security-testing.md#run-the-scripted-checks). `pnpm verify` doesn't include them.
- **A new or changed test is not test setup.** It follows the row of the code it tests. Test setup is what many tests share: the Playwright and Vitest configuration, helpers and shared fixtures (such as `global-setup.ts`, `import-files.ts`, `ux-audit.ts`, `integration-helpers.ts`, `test-helpers.ts`) and the scripts that start the tests. A new fixture for one spec is not.
- **While building or fixing,** run only the tests for the part that changed.
- **Before the first push,** take in `main` and run the row's checks once, on the final version. Run them again only when you change the code after that, other than by taking in `main`, which [needs less](branching-and-prs.md#what-to-test-after-taking-in-main).
- **The reviewer** doesn't repeat these checks, at any [review level](#how-much-review-a-change-needs). They run only what their own review needs: the UX checks for changed screens, the changed tests when only tests change, and `pnpm verify docs-link` when the rules named at High change.
- **In the PR,** name the row, the review level, and the browser tests you ran with their result, next to the summary. A selection always ends as INCOMPLETE; that is fine when every check of the row passed, or the owner allowed the skip.

#### Affected browser tests

Run these before the push, with this worktree's `pnpm dev` running: `pnpm --filter @gctp/web test:e2e e2e/<name>.spec.ts`, with several files after each other if needed. They are:

- the specs that go through the changed screen or flow, and every new or changed spec;
- for a changed screen, also `ux-checks.spec.ts`;
- for a change to routing, tour planning or OSRM, also `map-cluster-plan.smoke.spec.ts`: GitHub uses straight lines, so only your run uses real routes;
- for a change that touches everything, or when it is unclear what it touches: all `*.smoke.spec.ts` files. That goes for shared test helpers, the Playwright settings and the scripts that start the stack.

A change that no screen or flow depends on, such as one to `scripts/land.mjs`, affects none. Say that in the PR.

### How much review a change needs

This is the only place that defines the review levels. The builder picks the level from the changed files, and again when the change is finished. When several levels fit, or it is unclear which one does, take the highest of them.

| Level | Change | Review |
|---|---|---|
| **Low** | docs; rewording an existing text to the [word list](../design/words.md); a small fix: something that exists now does or shows what it was meant to, such as a typo, a wrong colour or a crash, without a new screen, flow, API or data change | no separate review: the builder goes through [the checklist](#checklist-for-a-low-change) |
| **Normal** | a new screen, flow or API, or one that is meant to work or look different from before; a changed planner result; a separate tool that is new or meant to work differently; a change to only tests, unless they check less (see below); **everything this table doesn't name**, such as a refactor or a background job | one separate review |
| **High** | everything in the last row of the table above; the rules for tests, checks, reviews, pushes, merges and permissions, also when only docs, agent or skill files change | one separate review |

- **The area beats the size.** A one-line fix in the login is High. Docs that only describe such an area stay Low.
- **Tests that come with a feature or fix** follow its level.
- **A change to only tests is Normal, whatever code they test,** so also for the login. The row of that code decides only which checks to run, not the level. The reviewer runs the changed tests and judges from the diff whether they would catch the fault.
- **A test that checks less is High,** on its own or as part of a feature or fix. That covers changing, skipping or removing an existing test.
- **A separate review** is done by someone who didn't build the change. They get the brief, the branch and the builder's results for the [rough conditions](../../.claude/skills/feature/SKILL.md#rough-conditions), which they spot-check, not the builder's reasoning. They do the user's task in the app, read the diff and try to break the change. For changed screens they also run the [UX checks](#ux-checks-accessibility-touch-targets-screenshots), for their screenshots. For a tool they use the tool; for rules they follow the text.
- **Time for a review:** about 30 minutes for the first round and 15 for a later one, which looks only at the fixes. Using the app comes first. When the time is up, the reviewer reports what they found and what they didn't check.
- **Breaking code on purpose,** to see whether the tests notice: the reviewer may do it only for login, data loss and privacy, at most five times in a round, in a separate copy. The builder does it once for each promise in the brief.
- **Blockers and should-fix items** are fixed at every level. The reviewer takes **a second look** at the fixes only after a blocker, when the change is about sign-in, privacy or data stored on the server or in the browser, or when a fix adds or changes behaviour (for a tool, what it does; for rules, what they ask). For a change to only tests: only after a blocker, or when a fix changes what a test checks. Without a second look, the builder writes in the PR why none was needed. An item stays open until it is fixed and, where needed, looked at again.
- **Ready to push** means: at Low, every point of the checklist that applies holds; at Normal and High, the review has no open blockers or should-fix items. At every level the checks from the table above pass too.
- **When a problem slips through** at Low or Normal, that kind of change moves up a level: add it to this table.

#### Checklist for a Low change

Go through it on the finished change and put the result in the PR. If a point fails, fix it and check that point again.

1. **Still Low.** The full diff against `main` holds nothing from Normal or High.
2. **Every promise is checked.** For each thing the commits, docs or PR say the change does, name the test, or say how you tried it.
3. **It agrees with the rest.** Search for other places that state the same rule or show the same data. None of them contradicts the change.
4. **Docs: read them as a newcomer.** It is clear who does what and when, exceptions included, and the commands and paths exist.
5. **Fix of behaviour: the new test fails on the old code,** with the symptom that was reported. A corrected text or colour needs no new test.
6. **Fix: used in the running app,** on phone and desktop size, also after a reload and when done twice. A fix that touches offline behaviour is High, so offline isn't part of this list. Look at the screenshots of a changed screen; measure the contrast of changed colours.

## Unit tests — pure functions

For pure logic with no I/O: the GPX parser, TSP, clustering, score functions, marginal-trim, planner sub-routines, zod-derived helpers.

- Co-located: `foo.ts` → `foo.spec.ts` in the same directory.
- Framework: Vitest, in the packages and the apps.
- Run: `pnpm verify unit` (all packages) or `pnpm --filter @gctp/api test`.

Tests for pure code must not import anything that touches the network, the filesystem (beyond fixtures), or a clock — use injectable deps.

### The module rule

`module-rule.test.ts` (web, shared) and `module-rule.spec.ts` (API) fail when modules import each other in a circle, or when a base module imports a feature ([ADR-0060](../adr/0060-modules-without-circles.md)). The message names the files and lines, and what to do. The same tests find a `vi.mock` of a file that doesn't exist.

## Integration tests — real PostGIS via Testcontainers

For anything that touches SQL, PostGIS spatial fragments, or the routing/route_legs cache.

- Location: `apps/api/test/integration/`.
- Setup: one PostGIS Testcontainer per run (`global-setup.ts`), migrated once. `startPostgres()` in `postgres-fixture.ts` gives each test file a fresh copy of that database, so files never see each other's data. Shared service wiring (real collaborators against that database + faithful fakes for the queue / compute pool / OSRM) lives in `integration-helpers.ts`.
- **Something server-wide in a test,** such as creating or changing a login: use `startOwnPostgres()`, a server for that file only, and `stop()` it at the end. It costs a container and a migration run, so not for anything else. Example: `dev-sql.integration.spec.ts`.
- Run: `pnpm --filter @gctp/api test:integration` (needs Docker). One file: add its path, `pnpm --filter @gctp/api test:integration test/integration/<name>.integration.spec.ts`. A bare `vitest run` doesn't find these files. The run shares the cross-worktree test lock with e2e (below).
- **Any order:** the tests within a file run in a random order, a new one each run, so that none relies on what an earlier one left behind. A test that writes data starts with a user of its own (`makeUser()` in `beforeEach`) and sets up what it needs; base data that tests only read may stay shared. The run prints its seed at the start and at the end. To repeat an order: `pnpm --filter @gctp/api test:integration <file> --sequence.seed=<seed>`. That works only while the file has the same tests: with one added or removed, the seed gives another order. A failure in one order is a real finding, also when it shows up in the run of someone who changed something else: repeat it with its seed and fix the cause, don't just run again.
- **CI:** runs in the `integration` job — on merges to `main` (the pre-UAT point) and on manual `workflow_dispatch`, **not** on every PR (it's Docker-bound and slower). It is intentionally **not** a branch-protection required check; a red run means "don't promote to UAT yet". So it can drift if only unit CI is watched — run it before cutting a UAT version.
- **Never mock the database.** Mocked DB tests passed at a previous project while the prod migration was broken — the no-mock rule is a hard rule (see CLAUDE.md). The same applies to the OSRM and Overpass clients in integration scope: use a fake (e.g. the in-process `FakeOsrmClient`) if you need determinism, but the SQL must hit a real Postgres.

## E2E tests — Playwright

For the actual user flow: GPX upload → filter → plan → save.

- Location: `apps/web/e2e/`.
- Stack: the **dev stack** (`pnpm dev`: web :5173 → api :3030, dev Postgres/Valkey, UAT's OSRM) with the dev-login bypass and `VITE_E2E=1` — see [E2E test helpers](#e2e-test-helpers-vite_e2e). Each git worktree tests its own [dev slot](release-and-deploy.md#parallel-worktrees-dev-slots) automatically. Point elsewhere with `E2E_BASE_URL`.
- **Accounts:** a spec takes `test` and `expect` from `e2e/account.ts`, and only types from Playwright. Each test then runs as an account of its own, in `page` and in `request`, and the account is deleted after it, also when the test failed ([why](#tests-dont-share-what-they-change)). The test gets it as `account` (id, email, password). Without a session the dev stack answers as its dev user, so the fixture checks at the start and the end that the test is still signed in as its own account; a test that deletes it then sets `account.deletedByTest`. A session that drops and comes back during a test isn't noticed: what the test does in between is done as the dev user. Sign-up needs a stack without `TURNSTILE_SECRET`.
- **One heavy run at a time.** `test:e2e`, `test:integration` and `test:uat-command` take a lock shared by all worktrees ([scripts/with-test-lock.sh](../../scripts/with-test-lock.sh)); a second run waits for the first. Don't bypass it or stop the other run. A script of your own that starts a browser takes it too: `scripts/with-test-lock.sh scripts/lib/without-netlink.py node <script>`, one browser at a time. Unit tests, lint and typecheck run in parallel freely; run all unit tests with `pnpm verify unit`, which leaves room for the other worktrees.
- **One browser at a time here, two in each part on GitHub** (`workers` in `playwright.config.ts`). Beside other heavy work, two browsers ran out of the tests' time limits.
- **Offline in a test:** use `goOffline` and `goOnline` from `e2e/connection.ts`. The app needs about 10 seconds to notice that it is offline; `goOffline` lets the page's clock jump over them. After it, the clock runs on at normal speed, also after a reload and in other tabs. `short-drop.spec.ts` keeps the real clock: it checks those 10 seconds themselves.
- **The host's network doesn't matter.** Chromium drops its connections when any network interface on the host changes, and every container that starts or stops changes one, so pages used to lose half their modules (`net::ERR_NETWORK_CHANGED`) while other work ran. `test:e2e` ([scripts/e2e.sh](../../scripts/e2e.sh)) hides those changes from the browser with [without-netlink.py](../../scripts/lib/without-netlink.py) (Linux; without `python3` it warns and runs unprotected). Inside a run `sudo` and `os.networkInterfaces()` don't work. Start one spec the same way: `pnpm --filter @gctp/web test:e2e e2e/<name>.spec.ts`, not a bare `playwright test`.
- **Before a push** you run only the [affected browser tests](#affected-browser-tests); [GitHub runs the full set](#the-full-set-runs-on-github). `pnpm test:e2e` still runs the full set here, for when you want it.
- **E2E tests the integration points, not routing quality.** Don't assert real-road details (exact metres, leg alternatives) — CI's routes are straight lines. Routing behaviour belongs in unit/integration tests; a bug that needs real road geometry is reproduced there or as a local e2e against the dev stack (real OSRM).
- Slow: ~minutes. Don't write E2E tests for things a unit or integration test could cover instead.

### The full set runs on GitHub

The [`e2e` workflow](../../.github/workflows/e2e.yml) runs all browser tests on every push to a PR that changes at least one file that isn't Markdown. It uses a fresh PostGIS and Valkey and a **fake OSRM** (`infra/ci/fake-osrm.mjs`: straight lines, OSRM's wire format, [ADR-0041](../adr/0041-e2e-in-ci-with-fake-osrm.md)). A newer push cancels the running jobs.

- **Two parts, two browsers each.** The jobs `browser-tests (1)` and `browser-tests (2)` each run about half of the tests on a machine of their own. Playwright divides the spec files, so every test runs in exactly one part and a new spec needs no change in the workflow. The tests of one file stay together, in order. A run takes about 7 minutes (measured in two runs, December 2026).
- **`e2e` is the result of both parts:** a last job, green only when every part passed. A part that failed, was cancelled or didn't run makes it red.
- **What a failed part leaves behind:** traces, report and logs, as `e2e-results-part-<part>-attempt-<n>` on the run's page.
- **`pnpm land` refuses without a green run,** unless the PR changes only Markdown.
- **Wait for green** before you give the owner the acceptance message or offer UAT.
- **Red:** reproduce it here with that one spec before you push a fix. Each push costs a full run, so batch commits; no push-fix-push loops.
- **A [flaky test](#when-tests-are-flaky) makes the run red,** also when it passes on the retry.
- **Run it again only when the failure lies outside the tests,** such as a failed download or a runner that stopped. Use "Re-run failed jobs" on that run, and say so in the PR.
- **The run never started?** Start it on the branch: `gh workflow run e2e.yml --ref <branch>`.
- **Not again after the merge.** `pnpm land` requires a branch that is up to date with `main`, so the run on the PR tested the same files.

### UX checks (accessibility, touch targets, screenshots)

`apps/web/e2e/ux-checks.spec.ts` opens the main screens at desktop and phone size, including the empty, error and offline-banner states, and on each one:

- runs the axe WCAG 2.2 A/AA rules,
- on the phone, checks that every control is at least 44×44 px (`--tap-min`, [ux-strategy.md](../design/ux-strategy.md#accessibility--touch)),
- saves a screenshot to `apps/web/ux-screenshots/<device>/<screen>.png`. The folder is git-ignored. They are for looking at, not compared pixel by pixel. The `.json` beside each screenshot also lists the known issues found and what axe couldn't decide.

Run only these: `pnpm --filter @gctp/web test:e2e e2e/ux-checks.spec.ts`. GitHub runs them with the full set, but run them here before the push when a screen changes: you need the screenshots.

- **New screen or state?** Add an `auditScreen(page, "<name>")` call to the spec.
- **A failure** names the rule, the element and the measured value. Fix the UI. `ux-known-issues.ts` holds only the problems that existed when the checks were added; a new entry needs the owner's OK, and it covers only that kind of element at today's size. Most entries go by class, so a new control of a listed kind (another `button.primary`, say) is covered too: check new controls by eye. The last test fails on entries that match nothing any more: remove an entry together with its fix.
- Axe finds only part of the accessibility problems. It can't judge text over the map, keyboard flow or whether a label is clear; a reviewer still checks those.

## Tests don't share what they change

**Tests may share base data that they only read. What one test changes, no other test reads or changes, in any order.** Otherwise one test deletes another's tours, or passes only after another one ran.

- **Browser tests:** an account per test, so nothing has to be cleaned up before or after. Data that belongs to no account is shared by all of them. So each kind has **one spec that writes it**, and that spec removes it again, also when it fails. Today that is only `landing-region-request.spec.ts`, for region requests.
- **Integration tests:** a database per file, from `postgres-fixture.ts`.
- **Checked by** `apps/web/src/lib/test-isolation.guard.test.ts`, with the unit tests. It lists the only files that may use Playwright's own `test` or name PostGIS, each with its reason. Add one only when the fixture can't work there, not to save time.

## Bugs: reproduce first, then fix

**Every bug gets an automated reproduction *before* the fix, and that
reproduction is committed as its regression test.** No exceptions for
"obvious" one-liners — the test is what stops the bug from silently coming
back, and watching it fail is how you prove you understood the cause.

1. **Reproduce.** Write the repro as a real test at the lowest level that
   captures the bug (below) and run it on the unfixed code: it must fail *for
   the reported reason* (assert the symptom the user saw, not a proxy). Use the
   reporter's own data shape where it matters — e.g. copy the affected tour /
   caches into the dev DB — and fold that shape into the test's fixture.
2. **Fix**, then run the same test green. No fix lands without a red run first.
3. **Keep it.** The repro *is* the regression test: never a throwaway script.
   An exploratory Playwright/curl session that found the cause gets ported into
   `apps/web/e2e/` (or down to a unit/integration test) before the fix merges.
4. **Fixed first by accident?** Prove the test bites with a negative control:
   revert just the fix locally, watch the test fail, restore.
5. **PR:** name the repro test and paste its red (pre-fix) failure line.

- **Reproduce at the lowest level that captures the bug.** A logic bug → a unit
  test on the (often newly-extracted) pure function. A SQL/spatial bug → an
  integration test against PostGIS. A user-flow bug → an e2e. Don't reach for an
  e2e when a unit test reproduces it: e2e is slow and flaky, and a unit test
  pins the cause more precisely. (Worked example: the boundary-halo render bug —
  ADR-0026 — was a radius-formula mismatch between the API pool and the web map
  fetch. The durable fix single-sourced the formula in
  `Tours.clusterPoolRadiusMeters`, and the regression test is two unit specs
  pinning that formula + the cache-union helper — not an e2e that would have
  needed grow-on, boundary-straddling fixture data.)
- **When a bug came from two code paths drifting apart** (client vs. server, or
  two callers of one rule), single-source the rule and test the shared unit —
  that kills the whole class, not just this instance.
- **If the only faithful reproduction is an e2e**, say so in the PR and write it;
  but first try to extract the buggy logic into something unit-testable.
- Pick the level deliberately — the **`test-levels`** skill (`.claude/skills/`)
  is the decision tree.

## E2E test helpers (`VITE_E2E`)

Playwright drives the real UI but can't read React/MapLibre internals (the map
paints to a WebGL canvas — there are no DOM markers to count). Instead of
scattering ad-hoc `window.__x` hooks, the web app exposes one explicit,
env-gated surface: `apps/web/src/lib/test-helpers.ts`. In a **dev-mode** build
that sets `VITE_E2E`, helpers appear under `window.__gctp` (e.g.
`window.__gctp.map`). Add new handles there as e2e needs them — keep the surface
small and documented.

Run e2e against a dev-mode, helper-enabled server:
`VITE_E2E=1 pnpm --filter @gctp/web dev` (Playwright's default baseURL is
:5173). The helpers exist **only** in dev mode by design — see the production
guarantees below.

**Production safety (two compile-time guarantees).** The gate is
`import.meta.env.DEV && VITE_E2E`, both inlined at build time:

1. *Not shipped.* Any `vite build` runs in production mode (`DEV === false`), so
   the gate folds to the literal `false` and esbuild dead-code-eliminates the
   whole helper body **and** the `window.__gctp` assignment. A prod `dist/`
   contains no executable reference to it (verified: `grep __gctp dist/**/*.js`
   → nothing; only the inert `.js.map` source map mentions the identifier).
2. *Can't be re-enabled.* Even if `VITE_E2E=1` leaks into a production build, the
   `DEV` conjunct is still `false`, so the helper stays stripped. There is no
   runtime switch to flip — `import.meta.env` is compile-time only. The
   deployment image (`infra/Dockerfile.web`) also never declares `VITE_E2E` as a
   build arg, so it can't reach the build in the first place.

## Coverage expectations

- Pure functions: high (90 %+). They're cheap; cover the edge cases.
- Repositories / services: cover happy path + each branch that produces a different SQL shape. No need to chase 100 %.
- UI: cover the user-visible behaviour, not internal component state.

## When tests are flaky

A test that fails and then passes is a finding, not noise: a suspected bug. Find the cause (the `test-levels` skill says how), or report the test by name with the failure output; don't just run it again. When the same test does it twice, fix the cause before the next feature.

Don't `.skip()` a flake without an `xfail` reason in code AND a tracking issue. Flaky tests degrade trust in the whole suite faster than missing tests do.
