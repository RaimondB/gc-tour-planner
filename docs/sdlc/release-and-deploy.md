# Release + deploy

## Local dev loop

```
pnpm install        # one-shot bootstrap
pnpm dev            # dev infra in compose + api+web local with hot reload
# Ctrl-C stops api+web; infra keeps running
pnpm dev:down       # stop dev infra (volumes preserved)
```

`pnpm dev` is a thin wrapper around [scripts/dev.sh](../../scripts/dev.sh) that:

1. Sources `scripts/dev.env` if present (defaults used otherwise — see [scripts/dev.env.example](../../scripts/dev.env.example)).
2. Builds `packages/shared` and `packages/db`, which api and web import as built code. Later edits to them aren't watched. After one, restart `pnpm dev`: rebuilding the package alone doesn't reliably restart the api, which then keeps running the old code.
3. Brings up dev infra (`postgres`, `valkey`) via [infra/docker-compose.dev.yml](../../infra/docker-compose.dev.yml) under compose project name **`gctp-dev`** with host ports **10000 above the standard ones**:
   - postgres `localhost:15432`
   - valkey `localhost:16379`
4. **OSRM is shared with UAT** (`http://localhost:5000`, the port that UAT opens [on this machine only](#which-ports-are-open)). Running a second OSRM instance OOMs the host — the NL-foot extract peaks at ~5-6 GiB during preprocessing and UAT already holds 8 GiB of the 16 GiB host. Dev only makes read-only HTTP calls; no risk to UAT data. Override via `OSRM_URL_DEV` if your UAT runs OSRM elsewhere.
5. Refuses to start if `API_PORT_DEV=3000` (another service on the host owns 3000).
6. Probes the OSRM URL (non-fatal): warns if unreachable. Planner endpoints 500 until UAT's OSRM is up; everything else (uploads, filtering, map markers, admin) works regardless.
7. Waits for postgres health (~5 s).
8. Creates or resets the read-only login that `pnpm dev:sql` uses ([below](#parallel-worktrees-dev-slots)).
9. Runs any pending migrations via `pnpm --filter @gctp/db migrate:up`.
10. Launches api on `localhost:3030` and web on `localhost:5173` in parallel with interleaved `[api]`/`[web]` logs. An edit in `apps/api/src` recompiles and restarts the api. Installed packages (`node_modules`) aren't watched: pnpm shares their files between worktrees, so an install in one worktree used to restart the api in the others. After installing a package that the code already imports, or upgrading an installed package, restart `pnpm dev`.
11. `Ctrl-C` cleans up api+web. Infra stays up.

### Parallel worktrees: dev slots

Several git worktrees can run `pnpm dev` at the same time. Each checkout has a **slot** ([scripts/lib/dev-slot.sh](../../scripts/lib/dev-slot.sh)): the main checkout is always slot 0 and keeps the ports above; a linked worktree claims the lowest free slot (1–4, `DEV_SLOT_MAX`) on its first `pnpm dev`. There is nothing to configure.

| Part            | Slot 0           | Slot *n*                               | Shared?                   |
| --------------- | ---------------- | -------------------------------------- | ------------------------- |
| OSRM            | UAT's            | UAT's                                  | yes (read-only)           |
| Postgres server | `:15432`         | the same server                        | yes                       |
| Database        | `gctp_dev`       | `gctp_dev_s<n>`                        | no — migrations differ    |
| Valkey          | `:16379`         | `:16379+n` (own container)             | no — job queues can't mix |
| api / web       | `:3030` / `:5173` | `:3030+10n` / `:5173+10n`             | no                        |

- **Database.** A new slot's database is a copy of `gctp_dev_template`, which is built once from `gctp_dev`, landuse polygons included, so no slot repeats the OSM import. Refresh it with `pnpm dev:slot template`; existing slots keep their data.
- **Reading the data.** `pnpm dev:sql "SELECT ..."` queries this checkout's database, `pnpm dev:sql --main "SELECT ..."` the main one. It takes one SQL argument and no psql commands (`\d`). It logs in as `gctp_ro`, a login on the shared server that `pnpm dev` creates. That login can read every table, in any slot's database, and has no right to change one. Queries stop after 30 s unless they change that limit.
- **What `pnpm dev:sql` doesn't prevent.** A query can:
  - create temporary tables and new large objects; neither changes existing data.
  - change the login's own settings, also per database. The next `pnpm dev` resets them.
  - set the login's own password. That opens no network login: the password counts as expired, and the login can't change that.
  - read every table on the dev server, including the password hash of the admin login. `pg_read_all_data` covers that table too, and there is no simple way to exclude it.
  - keep running after its caller is killed: up to the 30 s limit, or without end if it switched that limit off.

  `scripts/dev.env` runs as shell code, so whoever can edit it decides what the command does.
- **Settings.** A worktree without its own `scripts/dev.env` inherits the main checkout's, except the ports, the uploads folder and `AUTH_DEV_BYPASS` (on: Google sign-in only redirects back to the main checkout's port).
- **Stopping.** `pnpm dev:down` in a worktree stops that slot only. In the main checkout it stops the shared Postgres too, so it refuses while another slot runs (`--force` overrides).
- **Cleaning up.** Before removing a worktree run `pnpm dev:slot drop` in it: it frees the slot and deletes its database. Forgot? `pnpm dev:slot prune` drops the slots of worktrees that are gone. `pnpm dev:slot list` shows them all.
- **Memory.** A running slot costs roughly 2 GB (api and web with their watchers), so stop slots you aren't using.

### Separation from UAT

The dev stack runs in its own compose project with its own state. The one deliberate exception is OSRM, which is shared read-only.

| Concern            | UAT                                                                                                            | Dev                                                                  | Shared?             |
| ------------------ | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------- |
| Compose project    | `gctp`                                                                                                         | `gctp-dev`                                                           | no                  |
| Compose file       | `infra/docker-compose.yml`                                                                                     | `infra/docker-compose.dev.yml`                                       | no                  |
| Postgres host port | none (only the containers of the stack reach it)                                                               | `127.0.0.1:15432`                                                    | no                  |
| Valkey host port   | none (only the containers of the stack reach it)                                                               | `127.0.0.1:16379`                                                    | no                  |
| OSRM               | container, port 5000                                                                                           | **same container** via host:5000                                     | **YES (read-only)** |
| API host port      | none (only `web` nginx reaches it)                                                                             | 3030                                                                 | no                  |
| Web host port      | none (only the gctp cloudflared reaches it)                                                                    | 5173                                                                 | no                  |
| Postgres database  | `gctp`                                                                                                         | `gctp_dev`                                                           | no                  |
| Volumes            | `pgdata`, `valkey-data`, `osrm-data`, `gctp-uploads`                                                           | `pgdata-dev`, `valkey-data-dev` (uploads on host: `./data/uploads/`) | no                  |
| Public ingress     | dedicated Cloudflare Tunnel + Access ([ADR-0015](../adr/0015-isolated-network-dedicated-cloudflare-tunnel.md)) | n/a                                                                  | no                  |

Wiping dev state (`docker compose -p gctp-dev -f infra/docker-compose.dev.yml down -v`) can never touch UAT postgres or UAT valkey. OSRM is shared but stateless from the consumer's perspective — dev cache cells in `route_legs` are stamped `osrm_version='unknown'` (the dev api can't read UAT's `/osrm-meta/osrm-version.txt` from the host) and stay cleanly namespaced from UAT's version-stamped cells.

### When UAT's OSRM is offline

Dev iteration on UI, schema, uploads, and the admin surface doesn't depend on OSRM — the script probes the URL and warns but continues. Planner endpoints (`/tours/clusters`, `/tours/plan`) return 500 until OSRM is back. Re-start UAT's OSRM with `cd infra && docker compose up -d osrm`.

For the full container-shape stack (api + web also in compose), use the production-like recipe below — handy for validating Dockerfile changes or simulating a UAT-shape deploy.

## Environments & promotion

Three tiers, each with a clear owner and a clear source. A deployed stack is
isolated on its own Docker network behind a **dedicated Cloudflare Tunnel** with
**Cloudflare Access** in front ([ADR-0015](../adr/0015-isolated-network-dedicated-cloudflare-tunnel.md)); the only published port is for [programs on the host itself](#which-ports-are-open), and `web` (nginx) is the single same-origin edge that serves the SPA and reverse-proxies `/api/*` → `api:3000`.

| Tier     | Where                                          | Source                                              | Validated by                                      |
| -------- | ---------------------------------------------- | --------------------------------------------------- | ------------------------------------------------- |
| **dev**  | `gctp-dev` compose project (shared host, shifted ports) | the working tree under `pnpm dev`           | the author/agent — fast inner loop                |
| **UAT**  | the `gctp` compose stack (shared host)         | the **feature branch under test** (its own copy)    | the owner — tries it **before** the merge         |
| **prod** | a **separate host**                            | **`main`** (only ever merged code)                  | the PR is the final gate; prod is the live result |

The path for any change:

1. **dev** — the author/agent iterates and self-validates (`pnpm dev`; unit / integration / e2e per [testing.md](testing.md)).
2. **PR** — after [the review its level asks for](testing.md#how-much-review-a-change-needs), push the branch and open the PR into `main`; **CI is the final validation gate** (build / lint / typecheck / test / licenses / docs-links / e2e).
3. **UAT** — on green CI, when the owner wants to try the change before the merge, put the **feature branch** on UAT with [`pnpm uat`](#putting-a-branch-on-uat-pnpm-uat). The owner's Allow on that command is their OK. UAT runs one branch at a time.
4. **Merge** — on green CI, land it with `pnpm land`. The owner's Allow on that command is the acceptance ([merge policy](branching-and-prs.md#merge-policy)).
5. **prod** — prod tracks `main` on a separate host; promote **manually** after the merge. On the prod host:
   - `git checkout main && git pull --ff-only` — prod must sit exactly on `main`; if `--ff-only` refuses, the checkout drifted (don't force — investigate).
   - The API starts only with a database password of your own, not with the one in `infra/.env.example` ([how to change it](#changing-the-database-password)).
   - `OSRM_PORT` in `infra/.env` holds only a number ([how to check](#which-ports-are-open)).
   - In `infra/`: `docker compose pull postgres valkey cloudflared` and `docker compose build --pull`. The first gets the current builds of the ready-made images, the second also those that our own images are built on. **Never a plain `docker compose pull`:** that also gets a newer routing image, which may not accept the map data prepared by the old one.
   - `docker compose up -d`, then tail logs to confirm health + tunnel registration.

The public hostname route and the Access policy are dashboard state in Cloudflare Zero Trust, not in the repo; `CLOUDFLARE_TUNNEL_TOKEN` is the only related env knob.

> **This replaces the earlier "UAT tracks `main`" model.** UAT is where the owner tries a change before the merge and *does* run in-flight feature branches; **prod** is the always-`main` tier. Keep prod's checkout exactly on `main`. The checkout on the UAT host stays on `main` too: `pnpm uat` builds from its own clean copy of the commit.

### Putting a branch on UAT: `pnpm uat`

[scripts/uat.mjs](../../scripts/uat.mjs) is the way to change which version UAT runs. Run it on the UAT host in the main folder, on an up-to-date `main`; it refuses in a worktree, where a branch could change its own rules.

1. `pnpm uat check <branch>` only reads. It gives every reason why the branch can't go to UAT yet, or prints the exact command for step 2. The branch must be on GitHub and contain the latest `main`. It looks at CI only when the branch has a new migration (see [Migrations](#what-to-know-about-migrations) below). For any other branch, look yourself that the PR is green, [browser tests](testing.md#the-full-set-runs-on-github) included, before you offer UAT.
2. `pnpm uat deploy <branch> <full commit> --replaces <version> [--migration <name>]...` builds and switches. In a Claude session the owner's Allow on this request is the OK; tell them first what changed, what to try, that UAT is offline for a short while, and what `check` said is good to know.
3. `pnpm uat back <full commit> --replaces <version>` puts an earlier version back from its kept images, without a build. A deploy prints this line at the end. It needs its own Allow.

**Before the first use,** on a machine where Claude sessions may run commands: this command doesn't ask anything itself. The owner's Allow exists only when Claude Code has permission rules that always ask (`ask`) for `pnpm uat deploy`, `pnpm uat back`, `pnpm run uat` and its `npm` form, the same with an option before the name (such as `pnpm --silent uat deploy`), and for running `scripts/uat.mjs` directly with `node`. `pnpm uat check` may be allowed. Without those rules a session can change UAT unasked, so don't use the command there until they are in place.

What to know:

- **Nothing happens on a difference.** Both commands compare every argument with GitHub, UAT's containers and its database. If UAT already runs the commit, they say so and change nothing.
- **Which version UAT runs** comes from the commit label (`org.opencontainers.image.revision`) of the images of `api`, `jobs` and `web`; the command sets it on every build. If they run different commits, or an image has no usable label, the line names each service apart: `--replaces api=<commit>,jobs=<commit>,web=image:<id>`. A failed deploy returns to exactly those images, but `pnpm uat back` can't later.
- **It touches only `migrate`, `api`, `jobs` and `web`.** When the branch changes another service, its files, a network or a volume, or needs a setting that `infra/.env` lacks, it refuses. Do that part by hand first, with the owner's OK: a new setting goes in `infra/.env`; another service needs `docker compose up --build -d --no-deps <service>` in `infra/`. As long as the branch differs from `main` in such a service, the command keeps refusing, so then the whole deploy is [by hand](#deploying-by-hand). `check` also names what `main` changed in other services since the version UAT runs, and which parts of our own four are defined differently, such as `ports` or `privileged`: names only, never values.
- **It builds first and switches last.** Then it checks that the new images run, that the api answers through `web`, and that `web` serves the new website. If not, it puts the old images back and checks those. If that fails too, it says what runs: see [when both versions fail](#when-both-versions-fail).
- **Ctrl-C** before the first change (the migration or the switch) changes nothing. After that the command finishes or goes back by itself. During the backup it also ends its own dump in UAT's database; if it can't, it says so. Ctrl-C just before the dump connects is safe too, but then the dump may still run for a while. The next deploy with a migration ends such a dump first. **After a hard kill, run the same line again:** it finishes what was started. Until then, other lines are refused if UAT is halfway. The next `deploy` or `back` removes the half backup and the source copies that a killed one left.
- **One change at a time.** `check` also says when another worktree runs heavy tests, because a build slows those down; `deploy` doesn't wait for them.
- **Images are kept** for `pnpm uat back`, and never deleted by the command; after a deploy it says how many there are and how large. To clean up: `docker image ls 'gctp-*'`, then `docker image rm <repository>:<tag>` for every tag of a version you don't need. Keep the version that runs and the one to go back to. Don't use `--force`: without it Docker refuses to remove an image that a container uses.

#### What to know about migrations

- **They are named in the line,** in order.
- **A new migration waits for its PR.** UAT makes it [final](migrations.md#when-a-migration-is-final), so `check` and `deploy` refuse it until `pnpm land:check` says that the PR is ready to merge: checks green, up to date with `main`, no open review conversations. New means that neither UAT's database nor `main` has it. A branch without a new migration can go to UAT while checks still run.
- **Final migrations don't change.** Both commands refuse a file that differs from the one in a version UAT runs, and a branch that edits, renames or deletes a migration of `main`. Put the file back and make a new migration.
- **The order counts.** A new migration that is not newer than one that UAT or `main` already has needs a newer number, also when the numbers are equal: a database that has the other one can refuse it. A merged one that is older than one on UAT can't get a new number: UAT's backup from before the newer one must be restored first, with the owner's OK.
- **A migration that the branch lacks** but UAT's database has is refused. If the file was only renamed, give it its old name back. Otherwise it comes from another branch, and blocks every branch without it, also when that other branch was dropped or renamed. There are two choices: merge the branch that has it first, or restore the backup from before it, with the owner's OK.
- **A migration that can't be compared** ran on UAT, but the version UAT runs now doesn't have it: that deploy failed later, or UAT went back. `check` warns directly above the line, and `deploy` repeats it. If the file was edited, the warning names the commits: look which text ran. If it isn't the current one, put it back and make a new migration for the change. A rewritten history hides an edit. If UAT doesn't say every commit it runs, the warning only counts what can't be compared. A Claude session passes the warning on to the owner in the message just before the request.
- **Before a migration it makes a backup** in `UAT_BACKUP_DIR` (`infra/.env`), a folder outside the repo, and reads the whole file back. Only the user who runs the command can read it. The command never deletes a finished backup and reports how many there are: they hold personal data, so remove old ones by hand, within the retention that `/privacy` promises. A backup holds the database, not the uploaded files. Restoring one deletes what was added since, so it is a separate step that needs the owner's yes.
- **Going back doesn't undo a migration.** The old version then runs on the newer database. The review checks for each migration that this works; say so in the message to the owner when it doesn't.

#### Deploying by hand

Only for a change that the command can't make, such as another service, and with the owner's OK. **Never to get around a refused migration:** solve that reason first. Check with `pnpm uat check <branch>` that it gives no migration as a reason. Then check out the commit in the main folder, run `docker compose up --build -d` in `infra/`, and put the main folder back on `main`. Check that the deploy took: each rebuilt container's `CreatedAt` is from this run, a string new in this change is in the served bundle, and `/api/health` answers through `web`. A compose run can exit 0 and still leave an old container running. Images built this way have no commit label. Say which commit UAT runs.

#### When both versions fail

The command then says `UAT IS BROKEN`, why each version failed and what runs now. It tries nothing more by itself, and the way out is by hand, with the owner's OK for each change:

1. Look for the cause, usually outside the images: `docker compose ps` and `docker compose logs --tail 100 <service>` in `infra/`, free disk space, `postgres` and `valkey`.
2. Fix the cause. To try the **new** version again, run the same line again.
3. To get the **old** version instead: `latest` still names the images that worked last, so run `docker compose up -d --no-deps --no-build --force-recreate api web jobs` in `infra/` of the main folder. If one of them wasn't named `latest`, its image has the tag `image-<first 12 characters of its id>`: give it back with `docker tag gctp-<service>:image-<id> gctp-<service>:latest` first.
4. Check it as after any deploy [by hand](#deploying-by-hand). Then `pnpm uat check <branch>` works again: it sees that UAT runs the old images.

If the database already has the new migration, it stays: the old version runs on the newer database. Restoring the backup is a separate step that needs the owner's yes.

On prod, or by hand on UAT, DB migrations apply automatically on every `docker compose up`: the one-shot `migrate` service ([Dockerfile.migrate](../../infra/Dockerfile.migrate)) runs `node-pg-migrate up` against the live Postgres and exits 0; `api`, `jobs`, and `osm2pgsql-import` all `depends_on: migrate: service_completed_successfully`, so they wait until the schema is at the latest revision. No host-side migrate command is needed. A migration that the database already has never runs again, also not after an edit of its file.

OSRM preprocessing (first boot, ~10 min for a country extract) runs in the `osrm` service via `infra/osrm/bootstrap.sh`. The one-shot `osm-prep` service also keeps the coverage outlines current on every `compose up`: it downloads each configured region's Geofabrik `.poly` (and Geofabrik's index, for the names) into the OSRM data volume and removes outlines of regions no longer configured; the api loads them at start and daily into `coverage_areas` for the public coverage map ([design/coverage.md](../design/coverage.md)). After changing `OSRM_REGION(S)` on an existing deployment, `docker compose up --build -d` is enough: osm-prep fetches (or cuts) the new regions and merges them, OSRM rebuilds the graph for the new PBF (~10 min for two regions), and the osm2pgsql import notices the new PBF and re-imports landuse, parking and places (~30–40 min) — no `LANDUSE_FORCE_REIMPORT` needed. A region without its own Geofabrik extract is cut from its parent: `<parent>/<name>=r<relation id>` ([ADR-0055](../adr/0055-osrm-mmap-and-clipped-regions.md)). The region parsing and file names live in `infra/osm/regions.sh`, shared by the three containers. `osrm-routed` memory-maps the graph (`OSRM_MMAP=1`), so its memory follows use; keep the OSRM data volume on SSD. Subsequent boots reuse `osrm-data`. Landuse polygons are populated by a parallel one-shot `osm2pgsql-import` service into the existing Postgres (see [ADR-0009](../adr/0009-osm2pgsql-replaces-overpass.md)).

## OSM data refresh

Both OSRM and landuse refresh from the same Geofabrik PBFs. Run the unified refresh script when you want fresh OSM data:

```bash
./scripts/refresh-osm-data.sh
```

It re-downloads the regional PBFs, re-preprocesses OSRM, and re-imports landuse — all against the same daily snapshot, so the two halves stay in lockstep ([ADR-0010](../adr/0010-unified-osm-refresh.md)). Wall clock: ~15 min for NL alone, ~30 min for NL + NRW. Existing `route_legs` rows tagged with the previous `osrm_version` are automatically ignored on read and repopulate via `walking-precompute` on the next upload (or lazily on the next plan). A weekly host systemd timer to run the script is a planned follow-up.

## What's deliberately not here yet

- **No CI auto-deploy.** Both UAT (feature branch, [`pnpm uat`](#putting-a-branch-on-uat-pnpm-uat)) and prod (`main`, by hand) are promoted by a person's decision. Auto-deploy-on-merge for prod is a future option; the blast radius of a bad merge is why it's still a human step.
- No rollback button for prod. Rollback = revert the PR's merge commit (`git revert -m 1 <merge-commit>`) through a PR to `main` + re-promote. On UAT: `pnpm uat back`.

## Production (prod tier)

Prod runs on a **separate host** from UAT and tracks `main`. Per [docs/architecture/background-and-deploy.md](../architecture/background-and-deploy.md), it differs from UAT only in what is listed here. The server mode is the same: the images set `NODE_ENV=production`, and `infra/docker-compose.yml` doesn't change it (a unit test checks that). In that mode auth cookies are `Secure`, so sign-in needs https, and the API refuses to start with `AUTH_DEV_BYPASS` or with the example database password.

- `VITE_APP_ENV=production` in `infra/.env`: the app's name and icons, without the UAT badge ([ADR-0031](../adr/0031-per-environment-app-identity-and-icon-split.md)).
- TLS is terminated at the Cloudflare edge (the tunnel origin is plain HTTP on the internal network); no on-box cert. Authentication is the app's own session/OAuth, with Cloudflare Access in front per [ADR-0015](../adr/0015-isolated-network-dedicated-cloudflare-tunnel.md) / its staged removal in [ADR-0023](../adr/0023-staged-cloudflare-access-tunnel-removal.md).
- Backups on `pgdata`, `osrm-data`, and `gctp-uploads` (not yet automated). Losing `gctp-uploads` is not catastrophic — the parsed cache data lives in Postgres — but it removes the ability to re-run `POST /admin/uploads/:id/reprocess` against historical uploads, so users would have to re-upload their PQs to back-fill any new parsed field.
- `VITE_GARMIN_APP_URL` in `infra/.env`: its own [link to the Garmin app](#the-link-to-the-garmin-app).
- `VITE_SITE_URL` in `infra/.env`: its own address, for [the picture with a shared link](#the-picture-with-a-shared-link).
- Per-host resource limits (CPU/mem) via `mem_limit` in compose for the API and web services.

### The link to the Garmin app

`VITE_GARMIN_APP_URL` in `infra/.env` is the app's page in the Connect IQ Store ([FR-D1.7](../requirements/devices.md)). It is optional: without it the site doesn't mention the store. Never commit a real one.

| Value | What the site shows |
|---|---|
| empty | nothing about the store; the welcome page has no Garmin section |
| `soon` | that the app is waiting for Garmin's approval, without a link |
| the link | the link to the store |

- **The form** is `https://apps.garmin.com/en-US/apps/<id>`. Garmin's developer site shows its own address for an app, which the phone app doesn't open: use the `<id>` from it in this form.
- **When:** the link only once the app can be opened in the store. A new app isn't there until Garmin has approved it: use `soon` until then, and change it to the link after the approval. Nothing does that by itself. A beta app is a separate app with its own `<id>`, and Garmin shows its page only to the developer's own account.
- **On UAT,** set it before `pnpm uat deploy`, which builds the web app. A value changed later comes with the next commit that is deployed: `pnpm uat deploy` does nothing for the commit that UAT already runs. Don't build `web` by hand there: that builds the code of the main folder, and `pnpm uat` then no longer knows which version runs.
- **On prod,** also to change it later (such as `soon` to the link), the web app has to be built again, from the same code. In `infra/`, run `docker compose build web`, then `docker compose up -d --no-deps web`. The site is away for a few seconds.
- **Check:** look at the Garmin section on the welcome page, and open the link once if there is one. A mistyped `soon` would show up there as a link. Who visited the site before, in a browser or the installed app, sees the change after accepting the update message.

### The picture with a shared link

`VITE_SITE_URL` in `infra/.env` is the site's own address, as people type it: `https://<app-host>`. Chat apps and other sites need it to show the picture with a link to the site ([FR-W10](../requirements/web-app.md)). It is optional: without it they show only the title and description. Never commit a real one.

- **A wrong value** stops the build: one without `https://` or `http://`, with it twice, or without a domain name (such as `localhost`, which other sites can't reach). So the running site stays as it is. A path after the address is left out.
- **When it takes effect:** like the link to the Garmin app, it is built into the web app. So set it before the upgrade, or build the web app again as described there.
- **Who can see the picture:** other sites fetch it without signing in. Where a login stands in front of the whole site, as Cloudflare Access can, they see nothing of the page, so the setting does nothing there.
- **Check:** `curl -s https://<app-host>/welcome | grep og:image` shows the picture's address, and that address opens the picture. Then send yourself a link in a chat app. Chat apps keep what they saw before, some for days: a new `?` with any text behind the address makes them look again.

## Which ports are open

On UAT and prod, people reach the app only through the Cloudflare Tunnel. The stack publishes one port, on `127.0.0.1`: programs on the host reach it, other computers don't.

| Service                                      | On the host                        | For                                                                                |
| -------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------- |
| `osrm`                                       | `127.0.0.1:5000` (`OSRM_PORT`)     | the dev stacks on the same host, and [the map data refresh](#osm-data-refresh)     |
| `postgres`, `valkey`, `solver`, `api`, `web` | none                               | the containers reach each other over the stack's own network                       |

The dev stack's Postgres and Valkey are set to `127.0.0.1` too. A unit test checks every port in the compose files (`apps/api/test/setup-files.spec.ts`). A shared dev Postgres from before December 2026 moves there at the first `pnpm dev` in the main folder with this change, or when, after `pnpm dev:down` there, it is created again by a checkout with this change; `pnpm dev` in a worktree never recreates it. Stop the other dev stacks first, because their APIs lose the database.

The host needs Docker Engine 28 or newer: with an older one, computers on the same network can reach a port on `127.0.0.1` ([Docker's docs](https://docs.docker.com/engine/network/port-publishing/)).

**Opening the database:** in `infra/` on the host, `docker compose exec postgres sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'`. Backups are made in the container too, with `docker compose exec -T postgres pg_dump`.

**Only a number in `OSRM_PORT`.** The compose file puts `127.0.0.1:` in front. When the value in `infra/.env` starts with it too, compose refuses the command (`invalid IP address`) and changes nothing. To check: `grep '^OSRM_PORT=' infra/.env` shows a number and nothing else. Lines with `POSTGRES_PORT`, `VALKEY_PORT` or `SOLVER_PORT` do nothing any more and can stay.

**When a port in the compose file changes** (once, for the change of December 2026): prod gets it with the usual `docker compose up -d`. On UAT it is done by hand, with the owner's OK, because `pnpm uat` doesn't touch these services. First update the main folder to the `main` that has the change and check `OSRM_PORT` as above. Let no browser tests run: the dev stacks can't plan while routing restarts. Then run in `infra/`; the app is away for a short while:

1. `docker compose up -d --no-deps --no-build --pull never postgres valkey osrm solver`
2. `docker compose restart api jobs`
3. `docker compose restart web`

The data stays. Check afterwards:

- In `docker compose ps` only `osrm` has a port with an address in front, `127.0.0.1:`.
- `/api/health` answers through the site's own address.
- Planning one tour in the app works, so routing is back.
- `docker compose ps` shows `solver` as healthy.

## Changing the database password

For UAT or prod, in `infra/` of the main folder. On UAT it needs the owner's OK. The app is away from step 3 until step 4 is done, so read all steps first. Postgres reads `POSTGRES_PASSWORD` only when it creates an empty database, so changing `infra/.env` alone isn't enough.

1. Choose a password with letters and digits only: other characters can break `DATABASE_URL`.
2. Put it in `infra/.env` in both places: `POSTGRES_PASSWORD`, and `DATABASE_URL` between the `:` and the `@`. A running container keeps the old password, which still works. Run no other `docker compose up` and no `pnpm uat` until step 4 is done.
3. Set the same password in Postgres. Open `docker compose exec postgres sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'`, type `\password`, give the password twice, and leave with `\q`. It isn't shown, and not kept in a history or log. Go on at once: after this change the running app loses its database within seconds.
4. Recreate the containers that use it: `docker compose up -d --no-deps --no-build --pull never --force-recreate api jobs`, and then `docker compose restart web`. This uses the compose file of the main folder, so if the host runs a branch that isn't merged, `api` and `jobs` get the settings of `main`.
5. Check, in this order: first open a saved tour, then read `docker compose logs --tail 50 api`; it has no `password authentication failed`. With a wrong password the API is up and healthy, and its log is clean, until the first request that reads the database.

If the API can't sign in to the database, repeat step 3 with the password that is in `infra/.env`. If you correct `infra/.env`, repeat step 4 too.

A later `docker compose up` also recreates the `postgres` container, because its settings changed. The data stays. Does something outside this stack use the password, such as a backup job? Change it there too.

## When something breaks in UAT or prod

1. `docker compose logs --tail 200 <service>` first.
2. Check `docker compose exec valkey valkey-cli MONITOR` if BullMQ jobs look stuck.
3. `docker compose exec postgres psql ...` to read state directly.
4. Every `/api/*` request gets a 502 right after `api` (or `solver`) was recreated without `web`: nginx still holds the old container's address. `docker compose restart web`.
5. If it's a planner regression: bisect with `git log -- apps/api/src/tours/`, redeploy the last-known-good commit.
