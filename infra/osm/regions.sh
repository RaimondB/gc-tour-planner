# Copyright (C) 2026 Raimond Brookman and contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# The configured OSM regions and their file names, shared by osm-prep
# (infra/osrm/prep.sh), the OSRM entrypoint (infra/osrm/bootstrap.sh) and the
# osm2pgsql import (infra/osm2pgsql/bootstrap.sh) so the three always agree.
# POSIX sh: sourced by Debian dash, Alpine ash and Ubuntu dash.
#
# A region is a Geofabrik path (`europe/netherlands`), or a region cut from a
# Geofabrik extract by an OSM boundary relation (ADR-0055):
#   <parent>/<name>=r<relation id>     e.g. europe/sweden/skane=r54409
# meaning: download <parent>, keep what lies inside relation <id>.
#
# Before sourcing, set DATA_DIR (where the PBFs live in this container).
# After `regions_init`: REGIONS (the entries), REGION_COUNT, TARGET_PBF (the
# file OSRM and osm2pgsql read: the one region, or the merge of all).

# The entry's region path: `europe/sweden/skane`.
region_path() { printf '%s\n' "${1%%=*}"; }

# The entry's clip relation (`r54409`), empty for a whole Geofabrik extract.
region_clip() {
  case "$1" in
    *=*) printf '%s\n' "${1#*=}" ;;
    *) printf '\n' ;;
  esac
}

# The Geofabrik extract to download: the region itself, or a clip's parent.
region_source() {
  if [ -n "$(region_clip "$1")" ]; then
    dirname "$(region_path "$1")"
  else
    region_path "$1"
  fi
}

# File-name slug: `europe-netherlands`, `europe-sweden-skane-r54409` (the
# relation is part of it, so a different boundary never reuses an old cut).
region_slug() {
  slug=$(region_path "$1" | tr '/' '-')
  clip=$(region_clip "$1")
  printf '%s\n' "${slug}${clip:+-${clip}}"
}

# The region's own PBF (downloaded, or cut from its parent).
region_pbf() { printf '%s\n' "${DATA_DIR}/$(region_slug "$1")-latest.osm.pbf"; }

# A Geofabrik extract's PBF, by Geofabrik path.
source_pbf() { printf '%s\n' "${DATA_DIR}/$(printf '%s' "$1" | tr '/' '-')-latest.osm.pbf"; }

# Read OSRM_REGIONS (or OSRM_REGION) and check every entry. $1 = log prefix.
regions_init() {
  if [ -n "${OSRM_REGIONS:-}" ]; then
    list="${OSRM_REGIONS}"
  elif [ -n "${OSRM_REGION:-}" ]; then
    list="${OSRM_REGION}"
  else
    echo "[$1] ERROR: OSRM_REGIONS (or OSRM_REGION) must be set" >&2
    return 1
  fi
  REGIONS=$(echo "${list}" | tr ',' ' ' | tr -s ' ' | sed 's/^ //; s/ $//')
  REGION_COUNT=$(echo "${REGIONS}" | wc -w)
  for r in ${REGIONS}; do
    clip=$(region_clip "${r}")
    case "${clip}" in
      "") ;;
      r[0-9]*)
        case "${clip#r}" in
          *[!0-9]*)
            echo "[$1] ERROR: ${r}: the clip must be r<relation id>" >&2
            return 1
            ;;
        esac
        case "$(region_path "${r}")" in
          */*) ;;
          *)
            echo "[$1] ERROR: ${r}: a clipped region is <parent>/<name>=r<id>" >&2
            return 1
            ;;
        esac
        ;;
      *)
        echo "[$1] ERROR: ${r}: the clip must be r<relation id>" >&2
        return 1
        ;;
    esac
  done
  if [ "${REGION_COUNT}" -eq 1 ]; then
    TARGET_PBF=$(region_pbf "${REGIONS}")
  else
    slugs=""
    for r in ${REGIONS}; do slugs="${slugs:+${slugs}+}$(region_slug "${r}")"; done
    TARGET_PBF="${DATA_DIR}/merged-${slugs}-latest.osm.pbf"
  fi
}
