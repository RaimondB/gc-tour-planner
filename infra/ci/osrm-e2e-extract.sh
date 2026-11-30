#!/bin/sh
# Copyright (C) 2026 Raimond Brookman and contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Builds the small OSM extract the CI e2e job routes on (ADR-0041): two
# ~6 km boxes clipped from Geofabrik province extracts and merged into one PBF,
# so OSRM's foot graph builds in about a minute instead of the full country's
# ~10 min / 5-6 GiB. The boxes cover the e2e fixtures:
#   - Utrecht centre — smoke-pq.gpx (map / cluster / plan smoke specs)
#   - Huissen dyke   — replan-repro.gpx (saved-tour replan regression)
# A new fixture outside these boxes needs a box here (the CI cache key hashes
# this file, so the graph rebuilds automatically).
#
# Usage: osrm-e2e-extract.sh <out-dir>
# Writes <out-dir>/gctp-e2e-latest.osm.pbf — the name infra/osrm/bootstrap.sh
# expects for OSRM_REGION=gctp-e2e. Needs osmium-tool + curl. Idempotent.

set -eu

OUT_DIR="${1:?usage: osrm-e2e-extract.sh <out-dir>}"
TARGET="${OUT_DIR}/gctp-e2e-latest.osm.pbf"
if [ -f "${TARGET}" ]; then
  echo "[e2e-osm] ${TARGET} present — skipping"
  exit 0
fi
mkdir -p "${OUT_DIR}"

WORK=$(mktemp -d)
trap 'rm -rf "${WORK}"' EXIT

# region  bbox (minlon,minlat,maxlon,maxlat)
BOXES="utrecht:5.08,52.06,5.16,52.12 gelderland:5.88,51.93,5.97,51.97"

for entry in ${BOXES}; do
  region="${entry%%:*}"
  bbox="${entry#*:}"
  echo "[e2e-osm] ${region}: download + clip to ${bbox}"
  # --retry-all-errors: plain --retry skips refused/failed connections, which
  # is how a busy Geofabrik answers CI runners.
  curl --fail --location --retry 6 --retry-delay 10 --retry-all-errors \
    --silent --show-error \
    -o "${WORK}/${region}.osm.pbf" \
    "https://download.geofabrik.de/europe/netherlands/${region}-latest.osm.pbf"
  # complete_ways keeps every way that touches the box whole, so paths that
  # leave and re-enter it stay routable.
  osmium extract --strategy complete_ways --bbox "${bbox}" --overwrite \
    -o "${WORK}/${region}-box.osm.pbf" "${WORK}/${region}.osm.pbf"
  rm -f "${WORK}/${region}.osm.pbf"
done

osmium merge --overwrite -o "${TARGET}" "${WORK}"/*-box.osm.pbf
echo "[e2e-osm] wrote ${TARGET} ($(du -h "${TARGET}" | cut -f1))"
