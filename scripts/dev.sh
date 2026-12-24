#!/usr/bin/env bash
# Copyright (C) 2026 Raimond Brookman and contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Local dev environment for gc-tour-planner.
#
# Hard requirement: dev MUST NOT collide with a UAT compose stack on the
# same machine. We use a separate compose project name (gctp-dev), a
# separate compose file (infra/docker-compose.dev.yml), separate volumes,
# AND host ports shifted by +10000 from the UAT defaults. Port 3000 is
# reserved by another service on the host — the api default is 3030
# and the script refuses to bind 3000 if someone tries.
#
# What this does:
#   1. Pick this checkout's dev slot (scripts/lib/dev-slot.sh) and source
#      scripts/dev.env if present (or just use defaults).
#   2. Build packages/shared and packages/db, which api and web import built.
#   3. Bring up infra: postgres and valkey via the dev compose file.
#   4. Wait for postgres health, create the slot's database if it is new and
#      the read-only login of `pnpm dev:sql`, then run any pending migrations.
#   5. Launch api (slot 0: :3030) + web (slot 0: :5173) on the host with
#      hot reload + interleaved [api]/[web] logs. Ctrl-C stops both;
#      infra keeps running.
#
# Stop infra:  scripts/dev-down.sh    (or: docker compose -p gctp-dev
#                                            -f infra/docker-compose.dev.yml down)
#
# OSRM first boot takes ~10 min for a country extract; subsequent boots
# are seconds. We start it but don't block — uploads / filters / map
# markers work immediately; planner endpoints come online once OSRM
# finishes preprocessing. Tail with `docker compose -p gctp-dev
#   -f infra/docker-compose.dev.yml logs -f osrm`.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# shellcheck source=scripts/lib/dev-slot.sh
. "$ROOT/scripts/lib/dev-slot.sh"

prereq() {
  command -v docker >/dev/null 2>&1 || { echo "missing: docker"; exit 1; }
  command -v pnpm   >/dev/null 2>&1 || { echo "missing: pnpm";   exit 1; }
  [ -d "$ROOT/node_modules" ] || { echo "→ run 'pnpm install' first"; exit 1; }
  [ -f "$DEV_COMPOSE" ]       || { echo "missing: $DEV_COMPOSE"; exit 1; }
}
prereq

# Ports, database and Valkey depend on the slot: 0 for the main checkout, 1+ for
# a linked worktree. Per-machine overrides come from scripts/dev.env (gitignored).
# Raw GPX uploads go to ./data/uploads (gitignored) so they survive dev:down.
slot_claim
if pid="$(slot_pid "$SLOT")"; then
  slot_die "the dev stack of this checkout already runs (pid $pid); stop it with 'pnpm dev:down'"
fi
echo $$ >"$SLOT_REGISTRY/$SLOT/pid"
slot_env
echo "→ Dev slot $SLOT ($ROOT)"

# Dev shares UAT's OSRM (read-only HTTP, no data risk; second instance
# OOMs the host). Override if your UAT runs OSRM on a non-default port,
# or if you've manually started a dev-only OSRM somewhere else.
OSRM_URL_DEV="${OSRM_URL_DEV:-http://localhost:5000}"
# Landuse: ADR-0009 dropped the Overpass sidecar. landuse_polygons lives
# in the dev Postgres alongside everything else; populate it with one
# osm2pgsql-import run against the dev DB (or `docker compose -p gctp run`
# against UAT, then re-import the dev DB from a pg_dump if desired).

# Hard guard: 3000 belongs to another service on the host. Refuse to
# bind it even if dev.env tries — the conflict is silent until a request
# arrives, and then the failure mode is "why is another service 401-ing my API?"
if [ "$API_PORT_DEV" = "3000" ]; then
  echo "✘ API_PORT_DEV=3000 is reserved by another service on the host. Pick another (3030 default)."
  exit 1
fi

# Host-side URLs. Dev api/web run on the host, not in the compose network,
# so they need localhost + the shifted host-published port. OSRM is the
# odd one out — it shares UAT's instance to avoid OOM.
HOST_DB_URL="postgresql://${POSTGRES_USER_DEV}:${POSTGRES_PASSWORD_DEV}@localhost:${POSTGRES_PORT_DEV}/${POSTGRES_DB_DEV}"
HOST_VALKEY_URL="redis://localhost:${VALKEY_PORT_DEV}"
HOST_OSRM_URL="$OSRM_URL_DEV"

# api and web import the built packages, so a pull or branch switch would leave
# them on the old code. tsc skips the output when its build info looks current,
# even if dist is gone: remove that first.
echo "→ Building packages/shared + packages/db"
rm -f "$ROOT"/packages/{shared,db}/tsconfig.tsbuildinfo
(cd "$ROOT" && pnpm --filter @gctp/shared --filter @gctp/db build)

echo "→ Starting dev infra (project=$DEV_PROJECT)"
echo "  postgres   localhost:$POSTGRES_PORT_DEV  ($POSTGRES_DB_DEV)"
echo "  valkey     localhost:$VALKEY_PORT_DEV"
echo "  osrm       $OSRM_URL_DEV  (shared with UAT — read-only)"
echo "  uploads    $UPLOADS_DIR_DEV"
mkdir -p "$UPLOADS_DIR_DEV"

# Bring up postgres + valkey synchronously — api needs them at boot.
# OSRM is not a dev container; we point at UAT's already-running instance.
if [ "$SLOT" = 0 ]; then
  compose_shared up -d postgres valkey
else
  # Other worktrees use this Postgres: start it if needed, never recreate it.
  compose_shared up -d --no-recreate postgres
  compose_slot "$SLOT" up -d valkey
fi

# Quick reachability probe on UAT's OSRM. Not fatal — dev iteration on
# UI / uploads / admin doesn't need OSRM. Planner endpoints 500 until
# OSRM is up.
if ! curl -sf -o /dev/null --max-time 2 "$OSRM_URL_DEV/nearest/v1/foot/0,0"; then
  echo "  ! $OSRM_URL_DEV not reachable — planner endpoints will fail until UAT's OSRM is up."
fi

echo "→ Waiting for postgres"
for _ in $(seq 1 30); do
  if compose_shared exec -T postgres \
       pg_isready -U "$POSTGRES_USER_DEV" -d postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
if ! compose_shared exec -T postgres \
       pg_isready -U "$POSTGRES_USER_DEV" -d postgres >/dev/null 2>&1; then
  echo "  postgres did not become ready in 30s; check 'compose logs postgres'"
  exit 1
fi

[ "$SLOT" = 0 ] || dev_slot_db
dev_ro_login

echo "→ Running migrations"
DATABASE_URL="$HOST_DB_URL" pnpm --filter @gctp/db migrate:up

echo
echo "→ Launching api + web on the host"
echo "  api          → http://localhost:$API_PORT_DEV"
echo "  web          → http://localhost:$WEB_PORT_DEV"
echo "  swagger      → http://localhost:$API_PORT_DEV/docs/api"
echo "  bull-board   → http://localhost:$API_PORT_DEV/admin/queues"
echo "  Ctrl-C to stop api/web. Infra keeps running."
echo

# `set -m` enables job control so each `&`-backgrounded pipeline gets its
# own process group. Without this, SIGTERM to pnpm (the direct child)
# doesn't propagate to tsc-watch's spawned `node .dev/dist/main.js` or vite's
# child — they orphan and keep the ports bound after Ctrl-C.
set -m

cleanup() {
  trap - INT TERM EXIT
  echo
  echo "→ Stopping api/web"
  # `jobs -p` lists pgid leaders (pid == pgid since set -m). `kill -- -PID`
  # sends to the whole process group, catching grandchildren (vite, tsc-watch's
  # node .dev/dist/main.js).
  for pgid in $(jobs -p); do
    kill -TERM -- "-$pgid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
}
trap cleanup INT TERM EXIT

# Prefix every line with [api] or [web]. stdbuf forces line-buffering so
# the prefix appears on every line even when child processes batch writes.
run_prefixed() {
  local label="$1"; shift
  (cd "$ROOT" && exec "$@") 2>&1 | stdbuf -oL sed -u "s/^/[$label] /"
}

DATABASE_URL="$HOST_DB_URL" \
VALKEY_URL="$HOST_VALKEY_URL" \
OSRM_URL="$HOST_OSRM_URL" \
API_PORT="$API_PORT_DEV" \
UPLOADS_DIR="$UPLOADS_DIR_DEV" \
AUTH_DEV_BYPASS="${AUTH_DEV_BYPASS:-1}" \
AUTH_SESSION_SECRET="${AUTH_SESSION_SECRET:-dev-insecure-session-secret}" \
TURNSTILE_SECRET="${TURNSTILE_SECRET:-}" \
TOUR_PLANNER="${TOUR_PLANNER:-greedy}" \
LOG_LEVEL="${LOG_LEVEL:-info}" \
  run_prefixed api pnpm --filter @gctp/api dev &

WEB_PORT="$WEB_PORT_DEV" \
VITE_API_URL="http://localhost:$API_PORT_DEV" \
VITE_TURNSTILE_SITE_KEY="${VITE_TURNSTILE_SITE_KEY:-}" \
VITE_E2E="${VITE_E2E:-1}" \
  run_prefixed web pnpm --filter @gctp/web dev &

wait
