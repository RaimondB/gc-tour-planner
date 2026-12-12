#!/bin/sh
# Copyright (C) 2026 Raimond Brookman and contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Log retention for the web container (ADR-0045). Run by the nginx image's
# entrypoint before nginx starts: rotates /var/log/gctp/{access,error}.log
# into dated files at each day change and deletes files whose last write is
# LOG_RETENTION_DAYS or more days old. LOG_RETENTION_DAYS comes from the same
# PRIVACY_LOG_RETENTION_DAYS the api publishes on the privacy policy page, so
# the policy states what this enforces. `--once` rotates/prunes and exits.
set -eu

DIR="${GCTP_LOG_DIR:-/var/log/gctp}"
DAYS="${LOG_RETENTION_DAYS:-}"
case "${DAYS}" in
  '' | *[!0-9]* | 0) echo "gctp-log-retention: LOG_RETENTION_DAYS must be a whole number ≥ 1 (got '${DAYS}')" >&2; exit 1 ;;
esac
mkdir -p "${DIR}"

# Move a live log aside under the date of its last write.
rotate() {
  for f in access error; do
    if [ -s "${DIR}/${f}.log" ]; then
      d="$(date -r "${DIR}/${f}.log" +%F)"
      mv "${DIR}/${f}.log" "${DIR}/${f}-${d}-$(date +%H%M%S).log"
    fi
  done
  [ -f /var/run/nginx.pid ] && nginx -s reopen 2>/dev/null || true
}

# -mtime +N matches files last written N+1 or more days ago.
prune() {
  find "${DIR}" -type f -name '*.log' -mtime +"$((DAYS - 1))" -exec rm -f {} +
}

# A live log left by an earlier container from an earlier day is rotated first.
for f in access error; do
  if [ -s "${DIR}/${f}.log" ] && [ "$(date -r "${DIR}/${f}.log" +%F)" != "$(date +%F)" ]; then
    mv "${DIR}/${f}.log" "${DIR}/${f}-$(date -r "${DIR}/${f}.log" +%F)-$(date +%H%M%S).log"
  fi
done
prune

if [ "${1:-}" = "--once" ]; then exit 0; fi

(
  day="$(date +%F)"
  while sleep 300; do
    now="$(date +%F)"
    if [ "${now}" != "${day}" ]; then
      rotate
      day="${now}"
    fi
    prune
  done
) >/dev/null 2>&1 &

echo "gctp-log-retention: logs in ${DIR}, kept ${DAYS} days"
