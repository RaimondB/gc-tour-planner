#!/usr/bin/env bash
# Copyright (C) 2026 Raimond Brookman and contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Run a heavy test command (Playwright, Testcontainers) one at a time across all
# worktrees of this repo: with-test-lock.sh <command> [args…]
# A second run waits. The kernel releases the lock when the command ends, also
# after a crash. Without flock (macOS) the command runs unlocked.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# shellcheck source=scripts/lib/dev-slot.sh
. "$ROOT/scripts/lib/dev-slot.sh"

if ! command -v flock >/dev/null 2>&1; then
  echo "! flock not found: running without the cross-worktree test lock" >&2
  exec "$@"
fi

slot_paths
mkdir -p "$SLOT_REGISTRY"
exec 9>>"$SLOT_REGISTRY/test.lock"
if ! flock -n 9; then
  echo "→ Another worktree runs heavy tests ($(cat "$SLOT_REGISTRY/test.owner" 2>/dev/null)); waiting for it to finish" >&2
  flock 9
fi
echo "$ROOT" >"$SLOT_REGISTRY/test.owner"
exec "$@"
