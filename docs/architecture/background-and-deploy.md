# Background work + deployment

## Background work

Two BullMQ queues live behind Valkey:

- **`overpass-refresh`** — accepts a bbox + landuse kinds; the worker calls Overpass, upserts `osm_landuse`. Triggered by the `osm` service when its cache is stale.
- **`prefetch`** — opportunistic: warm OD legs around recently-viewed clusters. Cancellable; low priority.

Workers live in a dedicated `jobs` container (separate Node process) so a job storm doesn't degrade API latency.

## Deployment topology

Single `docker compose up` brings everything up locally and in production. Services:

| Service    | Image                                                           | Notes                                                                                                                                                                                                                                                                                    |
| ---------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres` | `postgis/postgis:16-3.4`                                        | Volumes: `pgdata`.                                                                                                                                                                                                                                                                       |
| `valkey`   | `valkey/valkey:8`                                               | Volumes: `valkey-data` (appendonly).                                                                                                                                                                                                                                                     |
| `osrm`     | `ghcr.io/project-osrm/osrm-backend` + `infra/osrm/bootstrap.sh` | Builds the foot graph (MLD: `osrm-extract` + `osrm-partition` + `osrm-customize`) from the PBF `osm-prep` downloaded, cut and merged for the configured regions, whenever that PBF or the profile changes; serves it with `osrm-routed --mmap` so memory follows use (ADR-0055). Volumes: `osrm-data`. The GHCR image (Alpine 3.21) is actively maintained; the legacy `osrm/osrm-backend` on Docker Hub was abandoned in 2021 with Debian 9 (EOL). |
| `api`      | `infra/Dockerfile.api` (multi-stage)                            | Reads DB + Valkey + OSRM + Overpass URLs from env.                                                                                                                                                                                                                                       |
| `web`      | `infra/Dockerfile.web`                                          | Nginx serving the Vite build; in dev, Vite dev server with HMR (override compose file).                                                                                                                                                                                                  |
| `jobs`     | `infra/Dockerfile.jobs`                                         | BullMQ workers; shares image layer cache with `api`.                                                                                                                                                                                                                                     |

Only `osrm` publishes a port, on `127.0.0.1`: programs on the host reach it, other computers don't ([which ports are open](../sdlc/release-and-deploy.md#which-ports-are-open)). The other services talk over the stack's own network, and people reach the app through the tunnel.

The images set `NODE_ENV=production`, so UAT and production run in the same server mode. Production differs only in:

- `VITE_APP_ENV=production`: the app's name and icons, without the UAT badge.
- `VITE_SITE_URL`: its own address, for the picture with a shared link.
- TLS terminated upstream (reverse proxy / load balancer).
- Backups on `pgdata` and `osrm-data`.
- A **separate host** from UAT; it tracks `main` and is promoted manually after each merge (UAT runs the in-flight feature branch when the owner wants to try it before the merge). See [sdlc/release-and-deploy.md](../sdlc/release-and-deploy.md#environments--promotion).
