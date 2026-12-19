#!/bin/sh
# Copyright (C) 2026 Raimond Brookman and contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# OSRM container entrypoint. Assumes the target PBF is already on /data —
# the `osm-prep` compose service downloads + (when multi-region) merges
# extracts before this container is allowed to start.
#
# Why prep is in a separate container: `osmium-tool` isn't in alpine
# community (the upstream osrm-backend image is alpine), so multi-region
# merge happens in a Debian-based one-shot service. See osrm/prep.sh.
#
# Required env (one of; parsed by infra/osm/regions.sh, as in osm-prep):
#   OSRM_REGIONS  (preferred) — comma- or space-separated regions.
#   OSRM_REGION   (legacy)    — single region.
# Optional:
#   OSRM_MMAP=0   load the graph into RAM instead of memory-mapping it.

set -eu

DATA_DIR="/data"
# Custom foot profile (ADR-0013): stock foot.lua + walkable cycleways.
# Bind-mounted to /opt/foot-gctp.lua; falls back to the stock profile if the
# mount is somehow absent so OSRM still boots.
PROFILE="/opt/foot-gctp.lua"
[ -f "${PROFILE}" ] || PROFILE="/opt/foot.lua"

# Region list + the PBF name (shared with osm-prep and the osm2pgsql import).
. /srv/regions.sh
regions_init osrm
OSRM_BASE="${TARGET_PBF%.osm.pbf}.osrm"

if [ ! -f "${TARGET_PBF}" ]; then
  echo "[osrm] ERROR: ${TARGET_PBF} missing — osm-prep should have produced it." >&2
  echo "[osrm]        Inspect with: docker compose logs osm-prep" >&2
  exit 1
fi

# MLD (Multi-Level Dijkstra) instead of CH: ~2-3 GiB peak preprocess vs 6-8
# GiB for CH contraction on NL-foot. CH OOM-killed us on the 16 GiB host; MLD
# fits comfortably inside the 4 GiB container cap. The trade-off is slightly
# slower /table queries on very large matrices, which is fine for our cluster
# discovery sizes (≤ 300×300).
#
# Extract version folds in BOTH the PBF and the profile (ADR-0013): a profile
# change must bump the version so cached route_legs from the old graph are
# ignored AND the re-extract below self-triggers. Cheap — the PBF is hashed
# once and we hash the two digests together.
VERSION_FILE="${DATA_DIR}/osrm-version.txt"
CURRENT_VERSION=$( (sha256sum "${TARGET_PBF}"; sha256sum "${PROFILE}") | sha256sum | cut -c1-16 )
BUILT_MARKER="${OSRM_BASE}.built-version"
BUILT_VERSION=$(cat "${BUILT_MARKER}" 2>/dev/null || true)

# Readiness probe: .partition + .cell_metrics are the MLD-specific outputs.
# Re-extract when either is missing OR the PBF/profile changed since the
# graph was last built. Re-running extract is idempotent (overwrites .osrm.*).
if [ ! -f "${OSRM_BASE}.partition" ] || [ ! -f "${OSRM_BASE}.cell_metrics" ] \
   || [ "${BUILT_VERSION}" != "${CURRENT_VERSION}" ]; then
  echo "[osrm] (re)building foot graph with ${PROFILE} (version ${BUILT_VERSION:-none} -> ${CURRENT_VERSION})"
  osrm-extract -p "${PROFILE}" "${TARGET_PBF}"
  echo "[osrm] osrm-partition"
  osrm-partition "${OSRM_BASE}"
  echo "[osrm] osrm-customize"
  osrm-customize "${OSRM_BASE}"
  echo "${CURRENT_VERSION}" > "${BUILT_MARKER}"
fi

# Publish the live extract identifier so route_legs rows can be tagged with it
# and leftovers from a previous extract/profile are ignored on read. Written
# every boot so a manual file delete self-heals on the next start.
echo "${CURRENT_VERSION}" > "${VERSION_FILE}"
echo "[osrm] extract version $(cat "${VERSION_FILE}") -> ${VERSION_FILE}"

# --mmap (ADR-0055): serve the graph from the files instead of loading it
# into RAM. The kernel caches the pages people route over and drops quiet
# areas under memory pressure, so resident memory follows use, not the area
# covered. /table timings are unchanged (compute-bound); the first query in an
# area not used before reads its pages from disk (tens of ms on SSD — keep the
# osrm-data volume on SSD). OSRM_MMAP=0 loads everything into RAM.
case "${OSRM_MMAP:-1}" in
  0 | false | no | off) MMAP_ARGS="" ;;
  *) MMAP_ARGS="--mmap" ;;
esac
echo "[osrm] osrm-routed listening on :5000 (MLD${MMAP_ARGS:+, mmap})"
# OSRM's default --max-table-size is 100, which trips the tour planner's
# cluster-discovery /table call (we send the full candidate pool, capped at
# 2000 in GreedyTspPlanner). Override via env if you ever push the pool higher.
MAX_TABLE_SIZE="${OSRM_MAX_TABLE_SIZE:-5000}"
# Worker thread count for osrm-routed. Defaults to the number of hardware
# threads, which can pin the box under load. NUC8i7BEH is 4C/8T; 4 is a
# sane middle (leaves headroom for postgres + api + the osm2pgsql-import
# container if it ever runs concurrently). Pair with the API-side
# OSRM_MAX_CONCURRENCY cap (HttpOsrmClient) — that bounds inbound, this
# bounds parallelism per request inside OSRM.
OSRM_THREADS="${OSRM_THREADS:-4}"
# WARNING keeps osrm-routed's per-request access lines out of the logs: their
# URLs carry coordinates, which during an ad-hoc walk include the walker's
# position (ADR-0037 amendment, ADR-0040). Set INFO locally to debug requests.
OSRM_VERBOSITY="${OSRM_VERBOSITY:-WARNING}"
# osrm-routed starts a connection's keep-alive timer (default 5 s) when it
# accepts it, and drops the connection once that runs out — also while the
# request still waits for a free thread. With more requests in flight than
# OSRM_THREADS (the api allows OSRM_MAX_CONCURRENCY) and /table calls of
# several seconds, the waiting ones were reset ("other side closed") and a
# whole walking-precompute job failed. Keep it well above the longest wait.
OSRM_KEEPALIVE_TIMEOUT="${OSRM_KEEPALIVE_TIMEOUT:-60}"
# shellcheck disable=SC2086  # MMAP_ARGS is empty or one flag.
exec osrm-routed --algorithm MLD --port 5000 ${MMAP_ARGS} \
  --max-table-size "${MAX_TABLE_SIZE}" \
  --threads "${OSRM_THREADS}" \
  --keepalive-timeout "${OSRM_KEEPALIVE_TIMEOUT}" \
  --verbosity "${OSRM_VERBOSITY}" \
  "${OSRM_BASE}"
