#!/usr/bin/env bash
# Copyright (C) 2026 Raimond Brookman and contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# The e2e suite: `pnpm test:e2e`, or one spec with
# `pnpm --filter @gctp/web test:e2e e2e/<name>.spec.ts`. Runs Playwright in the
# current directory, one run at a time across this repo's worktrees, with the
# browser shielded from the host's network changes (scripts/lib/without-netlink.py).

set -euo pipefail

SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
if python3 -c "" >/dev/null 2>&1; then # macOS can have a python3 that only fails
  set -- "$SCRIPTS/lib/without-netlink.py" playwright test "$@"
else
  echo "! python3 missing or not working: a container that starts or stops can fail page loads" >&2
  set -- playwright test "$@"
fi
exec "$SCRIPTS/with-test-lock.sh" "$@"
