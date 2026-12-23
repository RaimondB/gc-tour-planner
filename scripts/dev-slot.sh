#!/usr/bin/env bash
# Copyright (C) 2026 Raimond Brookman and contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Manage dev slots (see scripts/lib/dev-slot.sh and docs/sdlc/release-and-deploy.md).
#
#   dev-slot.sh list       slots, their web ports and worktrees
#   dev-slot.sh url        this checkout's web URL (Playwright's default baseURL)
#   dev-slot.sh drop       stop this worktree's slot and delete its database
#   dev-slot.sh prune      drop the slots of worktrees that no longer exist
#   dev-slot.sh template   rebuild the template database from the main dev database

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# shellcheck source=scripts/lib/dev-slot.sh
. "$ROOT/scripts/lib/dev-slot.sh"

slot_find

case "${1:-list}" in
  list)
    slot_list
    ;;
  url)
    [ -n "$SLOT" ] || slot_die "this worktree has no dev slot yet: run 'pnpm dev' first"
    slot_env
    echo "http://localhost:$WEB_PORT_DEV"
    ;;
  drop)
    [ -n "$SLOT" ] || slot_die "this worktree has no dev slot"
    slot_env
    slot_drop "$SLOT"
    ;;
  prune)
    mine="$SLOT"
    SLOT="${SLOT:-0}"
    slot_env
    for n in $(seq 1 "$DEV_SLOT_MAX"); do
      dir="$(cat "$SLOT_REGISTRY/$n/worktree" 2>/dev/null)" || continue
      if [ "$n" != "$mine" ] && [ ! -d "$dir" ]; then slot_drop "$n"; fi
    done
    ;;
  template)
    SLOT="${SLOT:-0}"
    slot_env
    [ "$SLOT" != 0 ] || DEV_BASE_DB="$POSTGRES_DB_DEV"
    dev_template_build
    ;;
  *)
    sed -n '5,12p' "$0"
    exit 2
    ;;
esac
