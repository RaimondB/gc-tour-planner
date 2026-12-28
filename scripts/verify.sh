#!/usr/bin/env bash
# Copyright (C) 2026 Raimond Brookman and contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# All local checks before a push: `pnpm verify`, or only some of them, such as
# `pnpm verify docs-link`. Keeps going after a failure and ends with a summary to
# paste in the PR.
#
# Checks: format lint typecheck build unit integration licence docs-link
# Not in here (docs/sdlc/testing.md): the browser tests, which run in full on
# GitHub, and what few changes need: check:pwa-account and test:uat-command.
#
# Exit code: 0 every check passed, 1 a check failed, 2 incomplete (nothing
# failed, but a check was skipped or files changed during the run), 64 wrong
# arguments, 130 interrupted. integration takes the cross-worktree test lock
# itself.

set -uo pipefail

# package.json starts this script with `exec`: pnpm takes a script killed by Ctrl-C
# for a success, and a shell in between is killed that way, so `pnpm verify && …`
# would go on. Without that shell, pnpm passes on this exit code.
trap 'echo "✘ pnpm verify was interrupted: no result" >&2; exit 130' INT TERM

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$ROOT" || exit 1

ALL="format lint typecheck build unit integration licence docs-link"
SELECTED=" ${*:-$ALL} "
for name in $SELECTED; do
  case " $ALL " in
    *" $name "*) ;;
    *)
      echo "✘ unknown check '$name'. Usage: pnpm verify [check…], with: $ALL" >&2
      if [ "$name" = e2e ]; then
        echo "  The browser tests run in full on GitHub. Here, run the ones your change" >&2
        echo "  affects: pnpm --filter @gctp/web test:e2e e2e/<name>.spec.ts" >&2
      fi
      exit 64
      ;;
  esac
done

# The tools behave differently with CI=1; a run here is always a local one.
unset CI

# Prints why check $1 can't run on this machine now, or nothing when it can.
missing() {
  case "$1" in
    integration)
      docker ps >/dev/null 2>&1 || echo "Docker is not available"
      ;;
    docs-link)
      lychee --version >/dev/null 2>&1 || echo "lychee is not installed"
      ;;
  esac
}

# TURBO_FORCE: turbo would replay an old pass when a file it doesn't track as an
# input changed (some unit tests read files outside their package).
# --continue: a failure in one package must not hide those in the others.
run_check() {
  local go_on="--continue=dependencies-successful"
  case "$1" in
    format) pnpm format:check ;;
    lint | typecheck | build) TURBO_FORCE=true pnpm run "$1" "$go_on" ;;
    # One package at a time: all at once they are too much for the processor, and
    # web tests reach their time limit. At low priority, so that the browser tests
    # of another worktree don't reach theirs.
    unit) TURBO_FORCE=true nice -n 19 pnpm run test "$go_on" --concurrency=1 ;;
    integration)
      pnpm exec turbo run build --filter=@gctp/db --filter=@gctp/shared &&
        pnpm --filter @gctp/api test:integration
      ;;
    licence) pnpm licenses:check ;;
    # Same arguments as the docs-links job in .github/workflows/ci.yml.
    docs-link)
      lychee --offline --include-fragments --no-progress \
        --exclude-path node_modules --exclude-path dist --exclude-path .turbo \
        './**/*.md'
      ;;
  esac
}

# Changes when a commit, a tracked file or the list of untracked files changes.
tree_state() {
  git rev-parse HEAD
  git status --porcelain
  git diff HEAD | git hash-object --stdin
}

COMMIT="$(git rev-parse --short=12 HEAD)"
TREE="no uncommitted changes"
[ -z "$(git status --porcelain)" ] || TREE="WITH UNCOMMITTED CHANGES"
STATE="$(tree_state)"

# Say it now, not after ten minutes of other checks.
for name in $SELECTED; do
  reason="$(missing "$name")"
  [ -z "$reason" ] || echo "! $name will be skipped: $reason" >&2
done

ROWS=""
FAILED=""
SELECTED_SKIPPED=""
passed=0 failed=0 skipped=0
for name in $ALL; do
  result=SKIPPED time="-" reason="not selected"
  case "$SELECTED" in *" $name "*) reason="$(missing "$name")" ;; esac
  if [ -n "$reason" ]; then
    skipped=$((skipped + 1))
    [ "$reason" = "not selected" ] || SELECTED_SKIPPED=1
  else
    printf '\n=== %s ===\n' "$name"
    start=$SECONDS
    if run_check "$name"; then
      result=pass
      passed=$((passed + 1))
    else
      result=FAIL
      failed=$((failed + 1))
      FAILED="$FAILED $name"
    fi
    [ "$name" != licence ] || reason="root package only, not the dependencies"
    time="$(((SECONDS - start) / 60))m$(printf '%02d' $(((SECONDS - start) % 60)))s"
  fi
  ROWS="$ROWS$(printf '%-12s %-8s %7s  %s' "$name" "$result" "$time" "$reason")"$'\n'
done

changed=""
[ "$(tree_state)" = "$STATE" ] || changed=1

if [ "$failed" -gt 0 ]; then
  headline=FAIL code=1
elif [ "$skipped" -gt 0 ] || [ -n "$changed" ]; then
  headline=INCOMPLETE code=2
else
  headline=PASS code=0
fi

# In a code fence, so that the columns survive in a PR description. The repo is
# public: only fixed text here, no paths, hostnames or command output.
printf '\n```\n'
echo "pnpm verify: $headline ($passed passed, $failed failed, $skipped skipped)"
echo "commit $COMMIT, $TREE"
echo "the browser tests (e2e) are not in here: run the affected ones yourself, GitHub runs them all"
[ -z "$changed" ] || echo "FILES CHANGED DURING THE RUN: run it again"
if [ $# -gt 0 ] && [ "$code" = 2 ] && [ -z "$changed$SELECTED_SKIPPED" ]; then
  echo "every selected check passed; the others did not run"
fi
printf '\n%s```\n' "$ROWS" | sed 's/ *$//'
[ -z "$FAILED" ] || printf '\nAfter the fix, check only what failed first: pnpm verify%s\n' "$FAILED"
exit "$code"
