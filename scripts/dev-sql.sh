#!/usr/bin/env bash
# Copyright (C) 2026 Raimond Brookman and contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Read a dev database (see docs/sdlc/release-and-deploy.md):
#
#   pnpm dev:sql "SELECT ..."          this checkout's database
#   pnpm dev:sql --main "SELECT ..."   the main dev database
#
# Runs as gctp_ro (scripts/lib/dev-ro-login.sql), which can't write.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# shellcheck source=scripts/lib/dev-slot.sh
. "$ROOT/scripts/lib/dev-slot.sh"

# pnpm 9 adds its arguments to the command in package.json as JSON strings, and
# a shell would run a `$(…)` inside those. So package.json ends in a here
# document, which makes them this script's input instead.
if [ "${1:-}" = --pnpm-args ]; then
  args=()
  while IFS= read -r -d '' arg; do args+=("$arg"); done < <(node -e '
    const input = require("node:fs").readFileSync(0, "utf8");
    const string = /"(?:[^"\\]|\\.)*"/g;
    if (input.replace(string, "").trim()) process.exit(1);
    for (const s of input.match(string) ?? [])
      process.stdout.write(JSON.parse(s) + "\0");
  ')
  set -- ${args[@]+"${args[@]}"}
fi

usage='usage: pnpm dev:sql [--main] "SELECT ..."'
if [ "${1:-}" = --help ]; then
  echo "$usage"
  exit
fi
main=""
if [ "${1:-}" = --main ]; then
  main=1
  shift
fi
sql="${1:-}"
[ $# = 1 ] || sql=""
case "$sql" in
  --*$'\n'*) ;; # SQL that starts with a comment line
  "" | -*)
    echo "$usage" >&2
    exit 2
    ;;
esac

# psql runs a -c value that starts with a backslash itself: `\!` is a shell and
# `\c - gctp` logs in as superuser. Further on, a backslash is a syntax error.
case "$sql" in
  \\*)
    echo "✘ psql commands (\\…) are not allowed, only SQL" >&2
    exit 2
    ;;
esac

slot_find
[ -n "$SLOT$main" ] || slot_die "this worktree has no dev slot yet: run 'pnpm dev' first"
slot_env
db="$POSTGRES_DB_DEV"
if [ -n "$main" ] && [ "$SLOT" != 0 ]; then db="$DEV_BASE_DB"; fi
# psql would take `user=gctp dbname=…` as a connection string, over -U.
case "$db" in
  "" | *[!A-Za-z0-9_-]*) slot_die "'$db' is not a plain database name" ;;
esac

status=0
compose_shared exec -T postgres \
  psql -X -v ON_ERROR_STOP=1 -P pager=off -U gctp_ro -d "$db" -c "$sql" \
  </dev/null || status=$?
# psql's own code for a failed connection; an SQL error is 1.
if [ "$status" = 2 ]; then
  echo "→ If the login or the database does not exist, run 'pnpm dev' once: it creates them." >&2
fi
exit "$status"
