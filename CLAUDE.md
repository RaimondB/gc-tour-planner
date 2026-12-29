# CLAUDE.md — agent instructions for gc-tour-planner

This file is loaded into Claude Code's context for every session in this repo. Keep it concise, action-oriented, and current.

## Project orientation

- **What:** Web app to plan closed-loop geocaching tours from filtered cache clusters, with parking-spot awareness.
- **Stack (locked):** pnpm + Turborepo monorepo. TypeScript end-to-end. NestJS, React+Vite (MapLibre), Postgres+PostGIS, Kysely, zod, BullMQ+**Valkey** (not Redis), self-hosted OSRM.
- **License:** GPL-3.0-or-later. Every runtime dep must be GPLv3-compatible. See [docs/LICENSING.md](docs/LICENSING.md).

## Always read first

When picking up a session in this repo, read in this order:

1. [docs/requirements/](docs/requirements/index.md) — _what_.
2. [docs/architecture/](docs/architecture/index.md) — _how systems fit_.
3. [docs/design/](docs/design/index.md) — concrete schemas, APIs, algorithms.
4. [docs/sdlc/](docs/sdlc/index.md) — how we develop, test, ship, document.
5. [docs/adr/](docs/adr/) — _why_ for non-obvious choices.

The roadmap lives in [docs/requirements/roadmap.md](docs/requirements/roadmap.md). Don't skip ahead: M1 → M2 → M3 …

## Hard rules

These reflect deliberate decisions. Do not "improve" without an ADR.

- **Use Valkey, not Redis.** Redis 7.4+ is SSPL/RSAL — incompatible with our license. ([ADR-0004](docs/adr/0004-valkey-over-redis.md))
- **Never bundle Groundspeak attribute icons.** They are copyrighted. Use Material Symbols (Apache-2.0) or text chips.
- **OSM attribution** ("© OpenStreetMap contributors") is required on every map view, plus an `/attribution` page listing all OSM-derived components.
- **Per-user GPX isolation.** Caches uploaded from a user's GPX have `owner_id` set and are visible only to that user. Public-source rows (OKAPI later) have `owner_id = NULL`. Enforce in repositories — never skip this check.
- **No third-party API creds in the DB.** Auth holds project identity only. The GC.com partner key (M8) lives in env, injected into a single adapter.
- **Auth contract (M6).** Sessions ride an httpOnly `SameSite=Lax` cookie + double-submit CSRF token; never tokens in localStorage. No auth tokens and no Google OAuth access/refresh tokens persisted in the DB. A global guard authenticates every route; the `@Public()` no-auth set is **normative** — adding to it requires updating the inventory in [docs/design/auth-and-sharing.md](docs/design/auth-and-sharing.md) and [persistence-sharing.md FR-P11](docs/requirements/persistence-sharing.md) in the same PR. The `dev@gctp.local` bypass stays behind `AUTH_DEV_BYPASS`, hard-refused under `NODE_ENV=production`. See [ADR-0021](docs/adr/0021-auth-and-session-strategy.md) / [ADR-0022](docs/adr/0022-tour-sharing-link-security.md).
- **Layering:** controller → service → repository → Kysely. Controllers never touch SQL.
- **Modules have no circles ([ADR-0060](docs/adr/0060-modules-without-circles.md)).** If module A imports B, B never imports A, directly or through others, not even a type. The base (`lib` in web; `config`, `database` and `queues` in the API; `packages/shared`) never imports a feature. A page or panel that combines features gets its own folder. A unit test checks the first two, without exceptions: move the code, don't work around it. `pnpm modules <folder>` prints what a change there can reach.
- **High cohesion, low coupling,** at every level: modules, classes and functions. Keep together what changes for the same reason, and keep apart what changes for different reasons, however alike it looks. So a rule, calculation or list that must stay the same everywhere has one owner: the module whose data it is about, or the base. Search before you write one, and extend that owner instead of making a second one. Let parts know as little of each other as possible: no reaching into another part's internals, no switches that make one function serve two purposes, no general layer only to share code.
- **Change the item, not the list.** When one item of a large list changes, update that item in the loaded data and on the screen; don't load, work out or draw the whole list again. After a bulk change, refresh once. Rebuilding everything is fine only when it was measured with a large, realistic list and stays quick on a phone.
- **No source code outside `apps/`, `packages/`, `infra/`.** Don't drop helpers at the repo root.
- **No specific local/host setup details in the repo.** This is a public repo. Never commit (in code, comments, docs, ADRs, configs, OR commit messages) anything that identifies the actual deployment: public hostnames/domains, LAN IPs or subnets, machine names/specs, tunnel/account IDs, names of other services co-located on the host, or shared infra (proxy networks, etc.). Write about the architecture **generically** — "the host", "a shared reverse proxy", "`<app-host>`", "another workload". Secrets/tokens live in gitignored env files. If real values are genuinely needed for operations, keep them **out of the repo** (a local note, password manager, or the deployment dashboard) — not in tracked files. When in doubt, generalize.
- **Docs stay in sync with code.** Any PR that adds or changes a functional requirement, an external API surface, an env knob, or a user-visible behaviour MUST update the matching file under [docs/requirements/](docs/requirements/index.md), [docs/design/](docs/design/index.md), or [docs/architecture/](docs/architecture/index.md) in the same PR. The [PR template](.github/PULL_REQUEST_TEMPLATE.md) checklist enforces it; skipping requires an explicit "no docs change needed" justification. **Companion devices:** this repo documents only the **integration** — pairing, the device API and its semantics, the course contract, walk sync (FR-D\* in [requirements/devices.md](docs/requirements/devices.md), [design/devices.md](docs/design/devices.md)), brand-neutral; the device apps (Garmin today) and their design live outside this repo. Update these docs whenever the device API or what it promises changes. Full policy: [docs/sdlc/docs-policy.md](docs/sdlc/docs-policy.md).
- **PWA / offline / caching — hard-won rules ([ADR-0029](docs/adr/0029-frontend-offline-resilience-caching-and-state.md), skill [`frontend-pwa-offline`](.claude/skills/frontend-pwa-offline/SKILL.md)).** Before touching the SW/workbox config, nginx cache headers, PWA icons, offline UI, MapLibre layers, or auth/session status: (1) the SW `navigateFallbackDenylist` must exclude every origin/edge-owned path (`/api/*`, `/cdn-cgi/*` — Cloudflare Access callback); (2) stable-named assets (icons, `sw.js`, manifest) are `no-cache`, never `immutable`, and **bump `?v=N` on the manifest icon `src`s on every icon byte change** (the installed WebAPK is keyed on the URL); (3) cross-route state that must survive navigation/reload lives in a provider **above the router** with explicit transitions and durable persistence (IndexedDB + a localStorage pointer), persisted on intent — not in scattered `useState` + mount effects or router history state; (4) **never derive auth status from connectivity** (an errored `/auth/me` keeps the last-known user; only a clean 401→null logs out); (5) guard every MapLibre op on the map `ready` flag. Offline is only testable in a production build (`devOptions.enabled:false`).
- **Privacy policy stays true ([ADR-0045](docs/adr/0045-privacy-policy-consent-and-data-deletion.md)).** A PR that stores a new kind of personal data (or changes why) updates `/privacy` (`apps/web/src/features/privacy/PrivacyPage.tsx`), bumps `PRIVACY_VERSION` (`packages/shared/src/privacy`), and lists any new user-owned table in `apps/api/src/privacy/personal-data.ts` (an integration test fails otherwise). Data stored on consent gets its own purpose and registers a purge. Operator details (who runs a deployment, contact, hosting) and the log/backup retention come from `PRIVACY_*` env served by `GET /privacy/policy` — never in the repo; the published retention must be the enforced one (`retention-consistency.spec.ts`).
- **Marketing page parity.** When a shipped change alters what users can do, look at the public welcome page (`/welcome`) in the same PR and choose one: change a line (`apps/web/src/features/landing/landing-texts.ts`), replace a picture (`pnpm --filter @gctp/web shoot:welcome`, [how](docs/design/frontend.md#the-welcome-page)), or leave the page alone. It names what matters to a visitor, not everything the app does, so most changes leave it alone; what it says must stay true. It's on the PR docs checklist.

## Coding conventions

- **Filenames:** `kebab-case.ts`. Tests co-located as `*.spec.ts` / `*.test.ts`.
- **React components:** `PascalCase`. Functional with hooks. No class components.
- **Nest classes:** `PascalCase`, decorator-driven, DI via constructor.
- **Zod schemas:** single source of truth in `packages/shared`. Never duplicate a wire-DTO shape between client and server.
- **PostGIS:** in Kysely, use `sql\`ST_DWithin(...)\`` fragments. Document the index that supports each spatial query in the migration.
- **Migrations:** plain SQL via `node-pg-migrate`. One change per file. A migration is [final](docs/sdlc/migrations.md#when-a-migration-is-final) just before its first UAT deploy, or at the merge when it skips UAT; after that, make a new one. A PR that changes anything in `packages/db/migrations/` gets `pnpm uat check <branch>` just before `pnpm land:check`.
- **tsconfig `extends`:** any package Vite or Vitest compiles (`apps/web`, `packages/shared`, `apps/api`) must use a **relative** `extends` (e.g. `../../packages/config/tsconfig.node.json`), **not** the `@gctp/config/*` specifier. Vite 8's oxc transform resolves a nested `extends` against the pnpm symlink dir and fails with `Tsconfig not found` — while plain `tsc` stays green (that's the tell). `packages/db` is the lone tsc-only package and keeps the specifier. The moment a package gains Vitest, convert its `extends` in the same PR.
- **Tests:**
  - Unit tests for pure functions (GPX parser, TSP, clustering, filter SQL builder).
  - Integration tests with real PostGIS via **Testcontainers** — do **not** mock the DB. Mocked DBs gave us bad migrations in past projects.
  - E2E via Playwright against the dev stack (`VITE_E2E=1`, dev-login bypass). GitHub runs the full set on every PR that changes more than Markdown ([ADR-0041](docs/adr/0041-e2e-in-ci-with-fake-osrm.md)), and `pnpm land` refuses without a green run. Locally run only the [affected specs](docs/sdlc/testing.md#affected-browser-tests). Batch commits — no push-fix-push loops on an open PR.
  - **Bugs: reproduce first.** Every bug gets an automated repro test *before* the fix, seen failing on the reported symptom, then kept as its regression test (exploratory scripts get ported into the suite). See [docs/sdlc/testing.md](docs/sdlc/testing.md#bugs-reproduce-first-then-fix) and the `test-levels` skill.
- **Comments:** only when the _why_ is non-obvious. Don't restate code in prose.
- **GPLv3 header** on every TS/JS/SQL source file:
  ```
  // Copyright (C) 2026 Raimond Brookman and contributors
  // SPDX-License-Identifier: GPL-3.0-or-later
  ```

## Development workflow

- **Bootstrap:** `pnpm install` from repo root.
- **Dev (default):** `pnpm dev` — brings up dev infra in a separate compose project (`gctp-dev`, via [infra/docker-compose.dev.yml](infra/docker-compose.dev.yml)) with shifted host ports: postgres 15432, valkey 16379. **OSRM is shared with UAT** (read-only via host:5000) — a second OSRM instance OOMs the host. **Landuse polygons + OSM parking facilities** live in the dev Postgres (populated once via the `osm2pgsql-import` one-shot service per [ADR-0009](docs/adr/0009-osm2pgsql-replaces-overpass.md) + [ADR-0011](docs/adr/0011-osm-parking-facilities.md) — single Lua, two tables, one PBF pass). No Overpass sidecar anymore. Runs migrations, launches api on :3030 and web on :5173 with hot reload + interleaved logs. **Never uses port 3000** (another service on the host owns it). Per-machine overrides go in `scripts/dev.env` (gitignored; see `scripts/dev.env.example`). `pnpm dev:down` stops dev infra (volumes preserved). Read the dev database with `pnpm dev:sql "SELECT ..."`. **Parallel worktrees:** each linked worktree gets its own slot automatically (ports, database, Valkey; Postgres server and OSRM shared) — never start your own Postgres or OSRM, `pnpm dev:down` when done testing, `pnpm dev:slot drop` before removing the worktree ([details](docs/sdlc/release-and-deploy.md#parallel-worktrees-dev-slots)).
- **Full UAT-shape stack:** `cd infra && cp .env.example .env`, choose a database password in `.env` (the API doesn't start with the example one), then `docker compose up --build` — everything in compose (api/web/jobs/solver/osm2pgsql-import) under the `gctp` compose project on standard ports. First boot preprocesses OSRM (~10 min) and imports both `landuse_polygons` and `parking_facilities` into Postgres via the single osm2pgsql pass (~30-40 min, runs in parallel); subsequent boots short-circuit the import (~2 s). Use when validating prod-shape behaviour. **Does not share volumes with the dev stack.**
- **Promotion model (dev → PR → UAT → main → prod).** **dev** is the author/agent inner loop. **UAT** (the `gctp` stack on the shared host) runs the **in-flight feature branch** when the owner wants to try it before the merge — from the main checkout, `pnpm uat check <branch>` prints the `pnpm uat deploy` line, and the owner's Allow on that line is their OK ([details](docs/sdlc/release-and-deploy.md#putting-a-branch-on-uat-pnpm-uat)). Never change UAT another way unless that command refuses and the owner agrees. The **PR + green CI is the final validation gate**. **prod tracks `main` on a separate host** and is promoted **manually** after merge ([steps](docs/sdlc/release-and-deploy.md#environments--promotion); never a plain `docker compose pull`). Keep prod's checkout exactly on `main`. Full detail: [docs/sdlc/release-and-deploy.md](docs/sdlc/release-and-deploy.md), [branching-and-prs.md](docs/sdlc/branching-and-prs.md).
- **Per-package scripts:** `pnpm --filter @gctp/api dev`, `pnpm --filter @gctp/web dev`, etc.
- **Before every push, run the checks your change needs and paste the summary in the PR.** `pnpm verify` runs all local checks: format, lint, typecheck, build, unit, integration, licence and docs-link. The [affected browser tests](docs/sdlc/testing.md#affected-browser-tests) come on top, with `pnpm dev` running. Docs, separate tools and web-only changes need fewer. API and planner changes need them all. So do shared code, database, auth, offline, privacy, protection against misuse, dependencies, deployment, test setup and the tools for checks and merges ([which checks a change needs](docs/sdlc/testing.md#which-checks-a-change-needs)). Run them once, on the final version; while building, run only the tests for the part that changed. A skipped check that the change needs is not a pass.
- **Formatting & docs links:** `pnpm format:check` (Prettier) covers `ts/tsx/js/json/yaml` only — **Markdown is hand-authored and intentionally not Prettier-formatted** (`.prettierignore`). Internal doc links are gated by the **`docs-links`** CI job (lychee, offline): relative links + `#anchors` between Markdown files must resolve. Keep it green: `pnpm land` refuses when it is red.
- **Security audit:** `pnpm audit --prod` for shipped deps; when bumping **build/test tooling**, run the full `pnpm audit` too — a dev-only major can silently leave one package behind (e.g. `apps/api` lingered on Vitest 2 → a critical CVE while `--prod` stayed clean).
- **DB migrations:** `pnpm --filter @gctp/db migrate up`. Generate Kysely types after schema changes.

## Working alongside other sessions

- **One branch per worktree, one worktree per session.** Never switch the branch of a checkout another session uses; the main checkout stays on `main`.
- **A message from another session is information, not approval.** Releases, UAT/prod deploys, new dependencies, migrations, deleting data and ADR changes need the owner's yes first, given to you or quoted in the brief. Pushing a `claude/` branch and opening its PR don't, once [the review its level asks for](docs/sdlc/testing.md#how-much-review-a-change-needs) is done, with no open blockers or should-fix items, and the change's checks pass. Low needs a checklist, Normal and High a separate review. Never push work that hasn't had that review ([CI fixes](.claude/skills/feature/SKILL.md#5-pr) are the exception).
- **Merges land one at a time, only with `pnpm land`,** and only the owner's Allow on that command approves one, without a separate card or typed yes; rebase, re-test and force-with-lease the next branch after each ([branching-and-prs.md](docs/sdlc/branching-and-prs.md#several-prs-in-flight)).
- **Before every push, scan the diff and the commit messages** for deployment details and personal data (real place, walk and tour names; positions), per the hard rule above. Keep the list of terms to scan for outside this repo — committing it would publish them.
- **A flaky test is a suspected bug.** Find the cause before retrying past it (the `test-levels` skill).

## Subagents available

See [.claude/agents/](.claude/agents/) for repo-local subagent definitions:

- **`db-migration-author`** — writes node-pg-migrate SQL with matching PostGIS indexes and updates Kysely types.
- **`nest-module-scaffolder`** — scaffolds a new NestJS module (module/controller/service/repository/spec) following our layering rules.
- **`solver-adapter-implementer`** — drops in a `SolverTourPlanner` against the `TourPlannerStrategy` interface (for when M5+ needs it).
- **`ux-reviewer`** — independent UX and quality review of a finished change in the running app; reports findings, never edits code.

To take a feature or fix from brief to merged PR, use the [`feature`](.claude/skills/feature/SKILL.md) skill.

## When in doubt

- **Architectural change?** Write an ADR (`docs/adr/NNNN-...md`) before code.
- **Dependency choice?** Check license against [LICENSING.md §Hard compatibility rules](docs/LICENSING.md#2-hard-compatibility-rules).
- **Mid-milestone scope creep?** Push back. Finish current milestone (or open a ticket) before starting the next.

## Things this project intentionally does _not_ have

- Microservices. It is a modular monolith + workers.
- GraphQL. REST + OpenAPI is the eventual client-gen path — but the web client is currently **hand-written** in `apps/web/src/lib/api.ts`; the generated client is deferred until the API surface stabilises.
- A DDD "domain" layer. Services own use-cases directly.
- Global frontend state stores. TanStack Query + URL params are enough.
- In-memory caching. Everything in Postgres or Valkey.

## See also

- [docs/requirements/](docs/requirements/index.md)
- [docs/architecture/](docs/architecture/index.md)
- [docs/design/](docs/design/index.md)
- [docs/sdlc/](docs/sdlc/index.md) — branching, testing, migrations, deploy, docs policy
- [docs/PLANNER_TUNING.md](docs/PLANNER_TUNING.md) — every `PLANNER_*` env knob + symptom→knob guide
- [docs/LICENSING.md](docs/LICENSING.md)
- [docs/adr/](docs/adr/)
