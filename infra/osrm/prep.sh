#!/bin/sh
# Copyright (C) 2026 Raimond Brookman and contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# One-shot OSM prep: download Geofabrik PBF extract(s) and, when more than
# one region is requested, merge them with `osmium merge` so OSRM can extract
# a single contiguous foot graph. Also keeps each region's outline (`.poly`)
# under /data/coverage for the public coverage map.
#
# Runs in a separate Debian-based container because `osmium-tool` is not in
# alpine community (verified against 3.21 stable + edge). The OSRM container
# stays on the upstream alpine image and just consumes the prepared PBF from
# the shared `osrm-data` volume.
#
# Required env: OSRM_REGIONS (preferred) or OSRM_REGION. Multiple regions
# come in comma- or space-separated; a region may be cut from a larger
# extract by a boundary relation (`europe/sweden/skane=r54409`, ADR-0055).
# See infra/osm/regions.sh.
# Volume:       /data is the same `osrm-data` named volume OSRM mounts.

set -eu

DATA_DIR="/data"
# Region list + file names (shared with the OSRM and osm2pgsql entrypoints).
. /srv/regions.sh
regions_init osm-prep
COVERAGE_DIR="${DATA_DIR}/coverage"

# Tools are installed once per run, and only when something must be fetched.
ensure_tools() {
  [ -n "${TOOLS_READY:-}" ] && return 0
  echo "[osm-prep] installing osmium-tool + wget"
  # DEBIAN_FRONTEND=noninteractive suppresses debconf's "TERM is not set"
  # fallback chatter when apt runs without a TTY. Purely cosmetic; doesn't
  # change what gets installed.
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends \
    osmium-tool wget ca-certificates
  rm -rf /var/lib/apt/lists/*
  TOOLS_READY=1
}

# Coverage outlines (FR-R1, ADR-0054): Geofabrik publishes each extract's
# boundary as `<region>.poly`; the api loads them for the public coverage
# map. A clipped region's outline is its boundary relation exported as
# `<region>.geojson` (ADR-0055). Kept in step with the configured regions on
# every run (a few KB each), also when the extract itself is already there.
# A missing outline is a warning, never a failed prep: routing doesn't need
# it.
CLIPS_DIR="${DATA_DIR}/clips"

# The boundary relation (with its members) a clipped region is cut by.
clip_boundary() { echo "${CLIPS_DIR}/$(region_slug "$1").osm"; }

# Export a clipped region's outline from its boundary, when that is newer.
clip_outline() {
  boundary=$(clip_boundary "$1")
  geo_out="${COVERAGE_DIR}/$(region_path "$1").geojson"
  if [ ! -f "${boundary}" ]; then
    echo "[osm-prep] WARN: no boundary for $1 yet; the coverage map won't show it" >&2
    return 0
  fi
  [ -f "${geo_out}" ] && [ "${geo_out}" -nt "${boundary}" ] && return 0
  ensure_tools
  mkdir -p "$(dirname "${geo_out}")"
  echo "[osm-prep] outline: $1 (from its boundary relation)"
  # type_id marks the relation's area `r<id>`: the api takes its polygons
  # and name, not those of closed member ways.
  if osmium export --overwrite -f geojson --geometry-types=polygon \
       --add-unique-id=type_id -o "${geo_out}.tmp" "${boundary}"; then
    mv "${geo_out}.tmp" "${geo_out}"
  else
    rm -f "${geo_out}.tmp"
    echo "[osm-prep] WARN: could not export the outline of $1" >&2
  fi
}

sync_outlines() {
  mkdir -p "${COVERAGE_DIR}"
  find "${COVERAGE_DIR}" \( -name '*.poly' -o -name '*.geojson' \) -type f |
    while read -r f; do
      rel="${f#"${COVERAGE_DIR}"/}"
      keep=""
      for r in ${REGIONS}; do
        if [ -n "$(region_clip "${r}")" ]; then want="$(region_path "${r}").geojson"
        else want="$(region_path "${r}").poly"; fi
        [ "${rel}" = "${want}" ] && keep=1
      done
      if [ -z "${keep}" ]; then
        echo "[osm-prep] outline no longer configured: ${rel}"
        rm -f "${f}"
      fi
    done
  for r in ${REGIONS}; do
    if [ -n "$(region_clip "${r}")" ]; then
      # Before its first cut there is no boundary yet; the cut exports it.
      [ -f "$(clip_boundary "${r}")" ] && clip_outline "${r}"
      continue
    fi
    out="${COVERAGE_DIR}/${r}.poly"
    [ -f "${out}" ] && continue
    ensure_tools
    mkdir -p "$(dirname "${out}")"
    echo "[osm-prep] outline: ${r}"
    if wget -q --tries=3 -O "${out}.tmp" "https://download.geofabrik.de/${r}.poly"; then
      mv "${out}.tmp" "${out}"
      FETCHED=1
    else
      rm -f "${out}.tmp"
      echo "[osm-prep] WARN: no outline for ${r}; the coverage map won't show it" >&2
    fi
  done
  # Geofabrik's index (no geometry, ~0.5 MB) gives the regions' proper names
  # ("Nordrhein-Westfalen", "United Kingdom"); refreshed with any new outline.
  index="${COVERAGE_DIR}/geofabrik-index.json"
  if [ -n "${FETCHED:-}" ] || [ ! -f "${index}" ]; then
    ensure_tools
    if wget -q --tries=3 -O "${index}.tmp" "https://download.geofabrik.de/index-v1-nogeom.json"; then
      mv "${index}.tmp" "${index}"
    else
      rm -f "${index}.tmp"
      echo "[osm-prep] WARN: no Geofabrik index; region names come from their paths" >&2
    fi
  fi
}

mkdir -p "${DATA_DIR}"
sync_outlines

# Fast path: target already present (re-run after first boot, or no-op pick
# up). Skip the rest, including the apt install when no outline was missing.
if [ -f "${TARGET_PBF}" ]; then
  echo "[osm-prep] target already present: ${TARGET_PBF}"
  exit 0
fi

ensure_tools

# A Geofabrik extract, downloaded unless already there.
fetch_source() {
  src_pbf=$(source_pbf "$1")
  if [ -f "${src_pbf}" ]; then
    echo "[osm-prep] cached: ${src_pbf}"
    return 0
  fi
  echo "[osm-prep] downloading: $1"
  wget --tries=5 -O "${src_pbf}.tmp" "https://download.geofabrik.de/$1-latest.osm.pbf"
  mv "${src_pbf}.tmp" "${src_pbf}"
}

# Is this Geofabrik path itself a configured (whole) region?
configured_whole() {
  for c in ${REGIONS}; do
    [ -z "$(region_clip "${c}")" ] && [ "$(region_path "${c}")" = "$1" ] && return 0
  done
  return 1
}

# Each region's own PBF: downloaded, or cut from its parent by the boundary
# relation (ADR-0055). `-s smart` keeps ways and multipolygons that cross the
# boundary whole, so routes and landuse at the edge stay complete.
for r in ${REGIONS}; do
  out=$(region_pbf "${r}")
  if [ -f "${out}" ]; then
    echo "[osm-prep] cached: ${out}"
    continue
  fi
  clip=$(region_clip "${r}")
  if [ -z "${clip}" ]; then
    fetch_source "${r}"
    continue
  fi
  parent=$(region_source "${r}")
  fetch_source "${parent}"
  parent_pbf=$(source_pbf "${parent}")
  boundary=$(clip_boundary "${r}")
  mkdir -p "${CLIPS_DIR}"
  echo "[osm-prep] boundary ${clip} from ${parent}"
  osmium getid --overwrite -r "${parent_pbf}" "${clip}" -o "${boundary}"
  echo "[osm-prep] cutting ${r} from ${parent}"
  osmium extract --overwrite -s smart -p "${boundary}" "${parent_pbf}" -o "${out}.tmp.osm.pbf"
  mv "${out}.tmp.osm.pbf" "${out}"
  clip_outline "${r}"
  # The parent is only the source of the cut; free its disk.
  configured_whole "${parent}" || rm -f "${parent_pbf}"
done

if [ "${REGION_COUNT}" -eq 1 ]; then
  # Single region — no merge needed; downloaded file IS the target.
  echo "[osm-prep] single region — no merge"
  exit 0
fi

# Multi-region merge. `osmium merge` drops an object that appears in two
# inputs only when it is the same version. Extracts downloaded on different
# days (a region added later, a clip cut from a newer parent, ADR-0055) share
# large objects — long-distance route relations, border ways — in different
# versions, and osm2pgsql then refuses the file ("relation id N appears more
# than once"). `osmium time-filter` reads the merge as history and keeps each
# object's newest version, so the regions' snapshots may differ.
set --
for r in ${REGIONS}; do
  set -- "$@" "$(region_pbf "${r}")"
done
echo "[osm-prep] merging ${REGION_COUNT} extracts into ${TARGET_PBF}"
# --overwrite covers the edge case where a previous run was interrupted
# mid-write and left a partial file behind.
MERGED="${TARGET_PBF%.osm.pbf}.merge.osm.pbf"
osmium merge --overwrite -f pbf -o "${MERGED}" "$@"
echo "[osm-prep] keeping the newest version of objects found in several extracts"
osmium time-filter --overwrite -f pbf -o "${TARGET_PBF}.tmp.osm.pbf" "${MERGED}"
rm -f "${MERGED}"
mv "${TARGET_PBF}.tmp.osm.pbf" "${TARGET_PBF}"
echo "[osm-prep] done"
