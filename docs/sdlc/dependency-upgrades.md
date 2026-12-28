# Dependency upgrades

How we keep dependencies current without betting the app on one un-reviewable diff. The _why_ behind this approach is [ADR-0016](../adr/0016-staged-dependency-upgrades.md); this page is the operational how-to.

## Principle: staged clusters, not big-bang

We do **not** run `pnpm update --latest` across the tree in one branch. Several breaking majors landing together is un-bisectable — when CI goes red you can't tell which major did it — and the risky ones (HTTP/DB layer, the browser app) can't be behaviourally validated without the Docker integration + Playwright e2e stacks.

Instead, upgrades land as **clusters**, each its own branch/PR, green before the next. A cluster groups packages that _must_ move together (peer-coupled) and excludes anything that would drag in an unrelated breaking major.

## The monthly update PR

On the 1st of each month Dependabot opens one PR with every minor and patch update of the npm packages, the GitHub Actions and the container images ([`.github/dependabot.yml`](../../.github/dependabot.yml)). Majors aren't in it: they go in clusters, as described on this page.

It is a separate [High](testing.md#how-much-review-a-change-needs) change, never part of a feature. Whoever takes it:

1. Copies the update to an own `claude/` branch in an own worktree, so that all checks run before the push. The Dependabot PR closes once `main` has the versions.
2. Checks the licences of the changed packages by hand, transitive ones too (step 4 of the [checklist](#per-cluster-checklist)).
3. Runs [`pnpm verify`](testing.md#before-every-push-pnpm-verify) and all browser tests. When something fails, takes the update that causes it out and lists it in the PR as held back.
4. Adds two commands to the steps for the next upgrade, for images that name only a major version, so no PR announces a newer one:
   - `docker compose build --pull` for Node (`node:22-…`), which our own images are built on.
   - `docker compose pull postgres valkey cloudflared` for the ready-made images, such as Valkey (`valkey:8`). Name them as here: without names it also gets a newer OSRM.

   The [steps for prod](release-and-deploy.md#environments--promotion) have both already. `pnpm uat deploy` does neither, so on UAT both are steps by hand, with the owner's OK. Don't run them in a worktree: they can replace the images UAT uses.

**Security updates** don't wait for the 1st. GitHub opens a PR for each as soon as it knows of a weakness, also when the fix is a major version. [Triage](#triage-not-every-advisory-needs-a-code-change) it right away.

**Not in the monthly PR,** so look at these by hand:

- PostGIS: a new version needs steps on the existing database.
- Ubuntu, for the osm2pgsql image: only LTS versions.
- Images without a version number, such as OSRM's `latest`.
- The solver's Maven packages (`infra/solver/pom.xml`).

nginx: take only versions with an even second number (1.30, 1.32); the odd ones are the development line.

## Cluster ordering

Roughly lowest-risk → highest-blast-radius. Current state:

| #   | Cluster                                                                                           | Status                                                                                                                                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Runtime security pass** — low-churn overrides + within-major patch bumps for live advisories    | ✅ merged (#11, #12)                                                                                                                                                                                                                                                                     |
| 2   | **Leaf bumps** — packages with no breaking peer coupling (fast-xml-parser, kysely, pino, tooling) | ✅ merged (#13)                                                                                                                                                                                                                                                                          |
| 3   | **NestJS 11 + Express 5 + multer 2 + bullmq/@bull-board**                                         | ✅ merged (#17) — [ADR-0017](../adr/0017-nestjs-11-express-5-migration.md) (Accepted); cleared all runtime advisories, UAT redeployed                                                                                                                                                    |
| 4   | **zod 4 (nestjs-zod stays 5)** — the shared wire contract                                         | ✅ merged (#19) — [ADR-0018](../adr/0018-zod-4-shared-wire-contract.md) (Accepted); currency-only (no advisory), bump + 6-line deprecation cleanup, UAT redeployed                                                                                                                       |
| 5   | **Frontend** — React 19 + maplibre-gl 5 + Vite (step 5→6→7→8) + Vitest 4                          | ✅ merged (#22) — [ADR-0019](../adr/0019-frontend-majors-react-vite-maplibre.md) (Accepted); currency-only (no advisory), added map + Discover-clusters e2e, UAT redeployed                                                                                                              |
| 6   | **TypeScript 6**                                                                                  | ✅ merged (#25) — [ADR-0020](../adr/0020-typescript-6.md) (Accepted); currency-only (no advisory), typescript-only 5.6.3→6.0.3 across all 5 pins, **zero code changes** (strict config absorbed the lib.d.ts tightening), UAT redeployed. **Last cluster — upgrade programme complete.** |

A bump's cluster is decided by its **coupling**, not its name. Example: `bullmq` looks like a leaf, but 5.78 widens `JobProgress` to include `string` (breaking `@bull-board/api` 6.5), and every newer `@bull-board` peer-requires `express ^5.2.1` — so `bullmq` belongs in cluster 3, not 2.

**Post-programme dev-tooling security sweep (2026-06-06).** After the six clusters landed, `pnpm audit --prod` was clean but the full (dev-inclusive) audit still flagged 15 advisories (1 critical), all in **build/test tooling** and **none reachable** in our usage. Root cause: cluster 5 moved `vitest` 2→4 on `web`+`shared` but left **`apps/api` on `vitest@2.1.9`**, which dragged in vulnerable `vite@5.4.11` + `esbuild`. Swept in one PR: `apps/api` vitest 2.1.9→4.1.8 (clears the critical + the vite/esbuild items — extends [ADR-0019](../adr/0019-frontend-majors-react-vite-maplibre.md)'s vitest-4 decision to the api), `turbo` 2.3.3→2.9.16, `eslint` 9.15.0→9.39.4 (in-range fix for `@eslint/plugin-kit` ReDoS — eslint 9.15 pinned `^0.2.3`, the patch is `≥0.3.4`), `@types/node`→22.19.20 (vite-8 peer floor). Putting api on vitest 4 made it oxc-processed, so its `tsconfig` `extends` needed the same relative-path fix cluster 5 applied to web/shared (see the oxc-symlink note in those tsconfigs). Full audit → **0**.

## Triage: not every advisory needs a code change

For each open advisory, decide **reachability** before reaching for a bump:

- **Reachable** → fix it (override to the patched version, or move the owning cluster forward).
- **Not reachable** → document why in the PR body and leave it. Forcing a cross-major override against an exact pin can break more than it fixes.

Examples currently triaged as not-reachable:

- `fast-xml-parser` XMLBuilder advisory — we only use `XMLParser` to parse GPX. (Closed anyway by the cluster-2 bump to v5.)
- `uuid` v3/v5/v6-with-`buf` advisory — the only consumer is `bullmq`'s `uuid@9` `v4()` ID generation.
- `file-type` DoS — only invoked via Nest's `FileTypeValidator`/`ParseFilePipe`, which we don't use (GPX upload uses `FileInterceptor` only).

## Choosing override vs. dependency bump

- **`pnpm.overrides`** (in the root `package.json`) — for a vulnerable **transitive** dep where the direct parent hasn't shipped a fix yet, and the patched version is API-compatible. Pin the exact patched version; re-evaluate at each pass (a stale override can fall behind a re-scored advisory — e.g. `path-to-regexp` 0.1.12 → 0.1.13).
- **Direct version bump** — for a dep we declare. Stay within the current major unless the cluster is explicitly a major migration.

## Per-cluster checklist

1. Branch off `main` (`chore/deps-<cluster>` or an `<area>/<slug>` for migration work).
2. Apply the bumps; `pnpm install`; commit `package.json` + `pnpm-lock.yaml` together.
3. Local gates: [`pnpm verify`](testing.md#before-every-push-pnpm-verify), which includes integration, and the [affected browser tests](testing.md#affected-browser-tests). GitHub runs all browser tests on the PR.
4. **Check the licences of the changed dependencies by hand**, transitive ones too: a major can drag in an SSPL/BUSL package, and `pnpm licenses:check` inspects only the root package. The GPLv3 rule is mandatory, see [LICENSING.md](../LICENSING.md).
5. Open one PR per cluster (see [branching-and-prs.md](branching-and-prs.md)); list what was **held back** and why.
6. A breaking-major cluster gets an ADR (status `Proposed`) before the code PR.
