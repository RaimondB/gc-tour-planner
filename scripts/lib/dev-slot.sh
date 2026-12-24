#!/usr/bin/env bash
# Copyright (C) 2026 Raimond Brookman and contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Shared by dev.sh, dev-down.sh, dev-slot.sh and with-test-lock.sh (sourced).
#
# A "slot" lets several git worktrees run the dev stack side by side. The main
# checkout is always slot 0 and keeps the documented ports and database. Each
# linked worktree gets the lowest free slot 1..DEV_SLOT_MAX on its first
# `pnpm dev`. The claim lives in the shared git directory, so every worktree
# sees it and nothing is ever tracked.
#
# Shared by all slots: OSRM and the dev Postgres *server*. Per slot: a database
# (branches can carry different migrations), Valkey, api and web.
#
# Callers set ROOT first.

DEV_PROJECT="gctp-dev"
DEV_COMPOSE="$ROOT/infra/docker-compose.dev.yml"
DEV_SLOT_MAX="${DEV_SLOT_MAX:-4}"
DEV_TEMPLATE_DB="gctp_dev_template"

slot_die() {
  echo "✘ $*" >&2
  exit 1
}

# Sets GIT_COMMON, MAIN_ROOT and SLOT_REGISTRY. Outside git (e.g. a source
# tarball) there are no worktrees: everything is slot 0.
slot_paths() {
  local common
  if common="$(git -C "$ROOT" rev-parse --git-common-dir 2>/dev/null)"; then
    GIT_COMMON="$(cd "$ROOT" && cd "$common" && pwd -P)"
    GIT_DIR_SELF="$(cd "$ROOT" && cd "$(git rev-parse --git-dir)" && pwd -P)"
  else
    GIT_COMMON="$ROOT/.dev-slots"
    GIT_DIR_SELF="$GIT_COMMON"
  fi
  MAIN_ROOT="$(dirname "$GIT_COMMON")"
  SLOT_REGISTRY="$GIT_COMMON/gctp-dev-slots"
}

# Sets SLOT to this checkout's slot, or "" when a linked worktree has none yet.
slot_find() {
  slot_paths
  SLOT=""
  if [ "$GIT_DIR_SELF" = "$GIT_COMMON" ]; then
    SLOT=0
    return
  fi
  local n
  for n in $(seq 1 "$DEV_SLOT_MAX"); do
    if [ "$(cat "$SLOT_REGISTRY/$n/worktree" 2>/dev/null)" = "$ROOT" ]; then
      SLOT="$n"
      return
    fi
  done
}

# As slot_find, but claims a slot when there is none. mkdir is the atomic step.
slot_claim() {
  slot_find
  mkdir -p "$SLOT_REGISTRY"
  if [ "$SLOT" = 0 ]; then
    mkdir -p "$SLOT_REGISTRY/0"
    echo "$ROOT" >"$SLOT_REGISTRY/0/worktree"
    return
  fi
  [ -z "$SLOT" ] || return 0
  local n
  for n in $(seq 1 "$DEV_SLOT_MAX"); do
    if mkdir "$SLOT_REGISTRY/$n" 2>/dev/null; then
      echo "$ROOT" >"$SLOT_REGISTRY/$n/worktree"
      SLOT="$n"
      return
    fi
  done
  echo "✘ All $DEV_SLOT_MAX dev slots are taken:" >&2
  slot_list >&2
  slot_die "free one with 'pnpm dev:slot drop' in its worktree, or 'pnpm dev:slot prune'"
}

# PID of the dev.sh that serves slot $1, if it is still alive.
slot_pid() {
  local pid
  pid="$(cat "$SLOT_REGISTRY/$1/pid" 2>/dev/null)" || return 1
  case "$(ps -o args= -p "$pid" 2>/dev/null)" in
    *dev.sh*) echo "$pid" ;;
    *) return 1 ;;
  esac
}

slot_list() {
  local n dir state
  for n in $(seq 0 "$DEV_SLOT_MAX"); do
    dir="$(cat "$SLOT_REGISTRY/$n/worktree" 2>/dev/null)" || continue
    state="stopped"
    slot_pid "$n" >/dev/null && state="running"
    [ -d "$dir" ] || state="worktree gone"
    printf '  slot %s  web :%s  %-13s  %s\n' "$n" "$((5173 + n * 10))" "$state" "$dir"
  done
}

# Loads dev.env and sets every *_DEV value for $SLOT. A linked worktree without
# its own (gitignored) dev.env inherits the main checkout's, minus the values
# that must differ per slot.
slot_env() {
  local own="$ROOT/scripts/dev.env" file="" key
  if [ -f "$own" ]; then
    file="$own"
  elif [ "$SLOT" != 0 ] && [ -f "$MAIN_ROOT/scripts/dev.env" ]; then
    file="$MAIN_ROOT/scripts/dev.env"
  fi
  if [ -n "$file" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$file"
    set +a
  fi
  DEV_BASE_DB="gctp_dev"
  if [ "$SLOT" != 0 ]; then
    if [ "$file" != "$own" ]; then
      DEV_BASE_DB="${POSTGRES_DB_DEV:-gctp_dev}"
      # The bypass goes back to its default (on): an OAuth redirect URI is
      # registered for the main checkout's port, so real sign-in can't work here.
      for key in VALKEY_PORT_DEV API_PORT_DEV WEB_PORT_DEV UPLOADS_DIR_DEV \
        AUTH_DEV_BYPASS; do
        unset "$key"
      done
    fi
    POSTGRES_DB_DEV="gctp_dev_s$SLOT"
  fi
  POSTGRES_USER_DEV="${POSTGRES_USER_DEV:-gctp}"
  POSTGRES_PASSWORD_DEV="${POSTGRES_PASSWORD_DEV:-gctp-dev}"
  POSTGRES_DB_DEV="${POSTGRES_DB_DEV:-gctp_dev}"
  POSTGRES_PORT_DEV="${POSTGRES_PORT_DEV:-15432}"
  VALKEY_PORT_DEV="${VALKEY_PORT_DEV:-$((16379 + SLOT))}"
  API_PORT_DEV="${API_PORT_DEV:-$((3030 + SLOT * 10))}"
  WEB_PORT_DEV="${WEB_PORT_DEV:-$((5173 + SLOT * 10))}"
  UPLOADS_DIR_DEV="${UPLOADS_DIR_DEV:-$ROOT/data/uploads}"
  # Compose interpolates these.
  export POSTGRES_USER_DEV POSTGRES_PASSWORD_DEV POSTGRES_DB_DEV
  export POSTGRES_PORT_DEV VALKEY_PORT_DEV
}

compose_shared() {
  docker compose -p "$DEV_PROJECT" -f "$DEV_COMPOSE" "$@"
}

# Slot $1's own compose project; it only ever starts valkey.
compose_slot() {
  local n="$1"
  shift
  docker compose -p "$DEV_PROJECT-s$n" -f "$DEV_COMPOSE" "$@"
}

# psql against database $1 on the shared dev server.
dev_psql() {
  local db="$1"
  shift
  compose_shared exec -T postgres \
    psql -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER_DEV" -d "$db" "$@"
}

dev_db_exists() {
  [ "$(dev_psql postgres -c "SELECT 1 FROM pg_database WHERE datname = '$1'")" = 1 ]
}

# (Re)builds the template from the main dev database. pg_dump rather than
# CREATE DATABASE … TEMPLATE, because the main dev api may be connected.
dev_template_build() {
  local name missing=""
  for name in $(dev_psql "$DEV_BASE_DB" -c "SELECT name FROM pgmigrations"); do
    [ -f "$ROOT/packages/db/migrations/$name.sql" ] || missing="$missing $name"
  done
  [ -z "$missing" ] ||
    slot_die "$DEV_BASE_DB has migrations this branch lacks:$missing — update the branch first"
  echo "→ Building $DEV_TEMPLATE_DB from $DEV_BASE_DB (may take a minute with landuse data)"
  dev_psql postgres \
    -c "DROP DATABASE IF EXISTS ${DEV_TEMPLATE_DB}_new" \
    -c "CREATE DATABASE ${DEV_TEMPLATE_DB}_new TEMPLATE template0"
  compose_shared exec -T postgres bash -o pipefail -c \
    'pg_dump -U "$1" "$2" | psql -v ON_ERROR_STOP=1 -q -U "$1" -d "$3" >/dev/null' \
    _ "$POSTGRES_USER_DEV" "$DEV_BASE_DB" "${DEV_TEMPLATE_DB}_new"
  dev_psql "${DEV_TEMPLATE_DB}_new" -c "ANALYZE"
  dev_psql postgres \
    -c "DROP DATABASE IF EXISTS $DEV_TEMPLATE_DB" \
    -c "ALTER DATABASE ${DEV_TEMPLATE_DB}_new RENAME TO $DEV_TEMPLATE_DB"
}

# Creates this slot's database if it does not exist yet.
dev_slot_db() {
  dev_db_exists "$POSTGRES_DB_DEV" && return 0
  # Two worktrees starting at once must not both build or copy the template.
  if command -v flock >/dev/null 2>&1; then
    exec 8>"$SLOT_REGISTRY/template.lock"
    flock 8
  fi
  dev_db_exists "$DEV_TEMPLATE_DB" || dev_template_build
  echo "→ Creating $POSTGRES_DB_DEV from $DEV_TEMPLATE_DB"
  dev_psql postgres \
    -c "CREATE DATABASE $POSTGRES_DB_DEV TEMPLATE $DEV_TEMPLATE_DB STRATEGY FILE_COPY"
  # The PostGIS image sets this on its own database; a copy doesn't inherit it.
  dev_psql postgres \
    -c "ALTER DATABASE $POSTGRES_DB_DEV SET search_path = \"\$user\", public, topology, tiger"
  exec 8>&-
}

# Creates or resets the read-only login of dev-sql.sh.
dev_ro_login() {
  dev_psql postgres <"$ROOT/scripts/lib/dev-ro-login.sql" >/dev/null
}

# Stops slot $1's api/web, when they run.
slot_stop_app() {
  local pid
  pid="$(slot_pid "$1")" || return 0
  echo "→ Stopping api/web of slot $1 (pid $pid)"
  kill -TERM "$pid"
  for _ in $(seq 1 20); do
    slot_pid "$1" >/dev/null || return 0
    sleep 0.5
  done
  slot_die "dev.sh (pid $pid) of slot $1 did not stop"
}

# Removes everything slot $1 owns: processes, Valkey, database and the claim.
slot_drop() {
  local n="$1"
  case "$n" in
    [1-9]) ;;
    *) slot_die "slot '$n' cannot be dropped (slot 0 is the main checkout)" ;;
  esac
  slot_stop_app "$n"
  compose_slot "$n" down -v
  dev_psql postgres -c "DROP DATABASE IF EXISTS gctp_dev_s$n WITH (FORCE)"
  rm -rf "${SLOT_REGISTRY:?}/$n"
  echo "→ Slot $n is free"
}
