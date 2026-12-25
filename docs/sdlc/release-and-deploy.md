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
3. Brings up dev infra (`postgres`, `valkey`) via [infra/docker-compose.dev.yml](../../infra/docker-compose.dev.yml) under compose project name **`gctp-dev`** with host ports shifted **+10000** from UAT defaults:
   - postgres `localhost:15432`
   - valkey `localhost:16379`
4. **OSRM is shared with UAT** (`http://localhost:5000`, UAT's host-published port). Running a second OSRM instance OOMs the host — the NL-foot extract peaks at ~5-6 GiB during preprocessing and UAT already holds 8 GiB of the 16 GiB host. Dev only makes read-only HTTP calls; no risk to UAT data. Override via `OSRM_URL_DEV` if your UAT runs OSRM elsewhere.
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
| Postgres host port | 5432                                                                                                           | 15432                                                                | no                  |
| Valkey host port   | 6379                                                                                                           | 16379                                                                | no                  |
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
**Cloudflare Access** in front ([ADR-0015](../adr/0015-isolated-network-dedicated-cloudflare-tunnel.md)); no host ports are published, and `web` (nginx) is the single same-origin edge that serves the SPA and reverse-proxies `/api/*` → `api:3000`.

| Tier     | Where                                          | Source                                              | Validated by                                      |
| -------- | ---------------------------------------------- | --------------------------------------------------- | ------------------------------------------------- |
| **dev**  | `gctp-dev` compose project (shared host, shifted ports) | the working tree under `pnpm dev`           | the author/agent — fast inner loop                |
| **UAT**  | the `gctp` compose stack (shared host)         | the **feature branch under test** (checked out)     | the owner — tries it **before** the merge         |
| **prod** | a **separate host**                            | **`main`** (only ever merged code)                  | the PR is the final gate; prod is the live result |

The path for any change:

1. **dev** — the author/agent iterates and self-validates (`pnpm dev`; unit / integration / e2e per [testing.md](testing.md)).
2. **PR** — after [the review its level asks for](testing.md#how-much-review-a-change-needs), push the branch and open the PR into `main`; **CI is the final validation gate** (build / lint / typecheck / test / licenses / docs-links).
3. **UAT** — when the owner wants to try the change before the merge, deploy the **feature branch** to UAT, after the owner's OK. On the UAT host:
   - `git fetch && git checkout <branch> && git pull --ff-only`
   - `cd infra && docker compose up --build -d` — recreates the stack + the `cloudflared` connector (migrations run via the one-shot `migrate` service, below). A single service is enough for a web-only change: `docker compose up --build -d web`.
   - `docker compose logs -f api web cloudflared` for the first minute.
   - Check that the deploy took: each rebuilt container's `CreatedAt` is from this run, a string new in this change is in the served bundle (`docker compose exec web grep -l '<string>' /usr/share/nginx/html/assets/*.js`), and `/api/health` answers through `web`. A compose run can exit 0 and still leave an old container running.
   - UAT runs one branch at a time. Say which branch or commit it runs whenever that changes, so no one tests against code they don't expect.
4. **Merge** — on green CI, land it with `pnpm land`. The owner's yes to that command is the acceptance ([merge policy](branching-and-prs.md#merge-policy)).
5. **prod** — prod tracks `main` on a separate host; promote **manually** after the merge. On the prod host:
   - `git checkout main && git pull --ff-only` — prod must sit exactly on `main`; if `--ff-only` refuses, the checkout drifted (don't force — investigate).
   - `cd infra && docker compose up --build -d`, then tail logs to confirm health + tunnel registration.

The public hostname route and the Access policy are dashboard state in Cloudflare Zero Trust, not in the repo; `CLOUDFLARE_TUNNEL_TOKEN` is the only related env knob.

> **This replaces the earlier "UAT tracks `main`" model.** UAT is where the owner tries a change before the merge and *does* run in-flight feature branches; **prod** is the always-`main` tier. Keep prod's checkout exactly on `main`; UAT's checkout floats with whatever branch is under test (reset it to `main` or the next branch as needed).

DB migrations apply automatically on every `docker compose up --build`: the one-shot `migrate` service ([Dockerfile.migrate](../../infra/Dockerfile.migrate)) runs `node-pg-migrate up` against the live Postgres and exits 0; `api`, `jobs`, and `osm2pgsql-import` all `depends_on: migrate: service_completed_successfully`, so they wait until the schema is at the latest revision. No host-side migrate command is needed. To re-run migrations explicitly (e.g. after editing a SQL file without bumping any image): `docker compose up -d --force-recreate migrate`.

OSRM preprocessing (first boot, ~10 min for a country extract) runs in the `osrm` service via `infra/osrm/bootstrap.sh`. The one-shot `osm-prep` service also keeps the coverage outlines current on every `compose up`: it downloads each configured region's Geofabrik `.poly` (and Geofabrik's index, for the names) into the OSRM data volume and removes outlines of regions no longer configured; the api loads them at start and daily into `coverage_areas` for the public coverage map ([design/coverage.md](../design/coverage.md)). After changing `OSRM_REGION(S)` on an existing deployment, `docker compose up --build -d` is enough: osm-prep fetches (or cuts) the new regions and merges them, OSRM rebuilds the graph for the new PBF (~10 min for two regions), and the osm2pgsql import notices the new PBF and re-imports landuse, parking and places (~30–40 min) — no `LANDUSE_FORCE_REIMPORT` needed. A region without its own Geofabrik extract is cut from its parent: `<parent>/<name>=r<relation id>` ([ADR-0055](../adr/0055-osrm-mmap-and-clipped-regions.md)). The region parsing and file names live in `infra/osm/regions.sh`, shared by the three containers. `osrm-routed` memory-maps the graph (`OSRM_MMAP=1`), so its memory follows use; keep the OSRM data volume on SSD. Subsequent boots reuse `osrm-data`. Landuse polygons are populated by a parallel one-shot `osm2pgsql-import` service into the existing Postgres (see [ADR-0009](../adr/0009-osm2pgsql-replaces-overpass.md)).

## OSM data refresh

Both OSRM and landuse refresh from the same Geofabrik PBFs. Run the unified refresh script when you want fresh OSM data:

```bash
./scripts/refresh-osm-data.sh
```

It re-downloads the regional PBFs, re-preprocesses OSRM, and re-imports landuse — all against the same daily snapshot, so the two halves stay in lockstep ([ADR-0010](../adr/0010-unified-osm-refresh.md)). Wall clock: ~15 min for NL alone, ~30 min for NL + NRW. Existing `route_legs` rows tagged with the previous `osrm_version` are automatically ignored on read and repopulate via `walking-precompute` on the next upload (or lazily on the next plan). A weekly host systemd timer to run the script is a planned follow-up.

## What's deliberately not here yet

- **No CI auto-deploy.** Both UAT (feature branch) and prod (`main`) are promoted manually — `git checkout … && docker compose up --build -d` on the relevant host. Auto-deploy-on-merge for prod is a future option; the blast radius of a bad merge is why it's still a human step.
- No rollback button. Rollback = revert the PR's merge commit (`git revert -m 1 <merge-commit>`) through a PR to `main` + re-promote (or, on UAT, check out a known-good branch and rebuild).

## Production (prod tier)

Prod runs on a **separate host** from UAT and tracks `main`. Per [docs/architecture/background-and-deploy.md](../architecture/background-and-deploy.md), it differs from UAT:

- `NODE_ENV=production` (UAT uses `NODE_ENV=uat`). The auth config refuses `AUTH_DEV_BYPASS` under production.
- TLS is terminated at the Cloudflare edge (the tunnel origin is plain HTTP on the internal network); no on-box cert. Authentication is the app's own session/OAuth, with Cloudflare Access in front per [ADR-0015](../adr/0015-isolated-network-dedicated-cloudflare-tunnel.md) / its staged removal in [ADR-0023](../adr/0023-staged-cloudflare-access-tunnel-removal.md).
- Backups on `pgdata`, `osrm-data`, and `gctp-uploads` (not yet automated). Losing `gctp-uploads` is not catastrophic — the parsed cache data lives in Postgres — but it removes the ability to re-run `POST /admin/uploads/:id/reprocess` against historical uploads, so users would have to re-upload their PQs to back-fill any new parsed field.
- Per-host resource limits (CPU/mem) via `mem_limit` in compose for the API and web services.

## When something breaks in UAT or prod

1. `docker compose logs --tail 200 <service>` first.
2. Check `valkey-cli MONITOR` if BullMQ jobs look stuck.
3. `docker compose exec postgres psql ...` to read state directly.
4. Every `/api/*` request gets a 502 right after `api` (or `solver`) was recreated without `web`: nginx still holds the old container's address. `docker compose restart web`.
5. If it's a planner regression: bisect with `git log -- apps/api/src/tours/`, redeploy the last-known-good commit.
