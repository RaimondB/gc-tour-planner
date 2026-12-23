#!/usr/bin/env bash
# Copyright (C) 2026 Raimond Brookman and contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Stop this checkout's dev stack. In a linked worktree: its api/web and Valkey
# only. In the main checkout: the dev infra compose project (project=gctp-dev),
# unless another slot still runs (--force overrides). Preserves volumes
# (pgdata-dev, valkey-data-dev) so re-running scripts/dev.sh
# boots back fast. To also wipe data:
#   docker compose -p gctp-dev -f infra/docker-compose.dev.yml down -v
#
# This NEVER touches the UAT compose project (gctp) — that's a separate
# project name with separate volumes.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# shellcheck source=scripts/lib/dev-slot.sh
. "$ROOT/scripts/lib/dev-slot.sh"

slot_find
[ -n "$SLOT" ] || slot_die "this worktree has no dev slot"
slot_env

if [ "$SLOT" != 0 ]; then
  slot_stop_app "$SLOT"
  echo "→ Stopping slot $SLOT's Valkey (database kept; the shared Postgres keeps running)"
  compose_slot "$SLOT" down
  exit 0
fi

# Slot 0 owns the Postgres server that the other slots use.
if [ "${1:-}" != "--force" ]; then
  for n in $(seq 1 "$DEV_SLOT_MAX"); do
    if slot_pid "$n" >/dev/null; then
      slot_list
      slot_die "slot $n still uses the shared Postgres; stop it first, or pass --force"
    fi
  done
fi

slot_stop_app 0
echo "→ Stopping dev infra (project=$DEV_PROJECT, volumes preserved)"
compose_shared down
