#!/bin/sh
# Copyright (C) 2026 Raimond Brookman and contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# osm2pgsql-import container entrypoint (ADR-0009).
#
# Imports landuse polygons from the shared OSRM PBF (file:// from the
# osrm-data volume) into landuse_polygons via osm2pgsql flex-output +
# landuse.lua. One-shot: writes landuse_import_meta row on success and
# exits 0. On subsequent boots, detects the metadata row and exits early.
#
# Required env (set by compose):
#   PG_HOST       postgres hostname
#   PG_PORT       postgres port
#   PG_USER       postgres user
#   PG_PASSWORD   postgres password
#   PG_DATABASE   postgres db name
#   OSRM_REGIONS (or OSRM_REGION)  the regions, as for osm-prep
#                 (infra/osm/regions.sh resolves the PBF name)
# Optional:
#   LANDUSE_FORCE_REIMPORT=1   skip the "already imported" short-circuit

set -eu

# Region list + the PBF name (shared with osm-prep and OSRM; mounted by
# compose from infra/osm/regions.sh). The PBF volume is /osrm-data here.
DATA_DIR="/osrm-data"
. /srv/regions.sh
regions_init landuse-import

if [ ! -f "${TARGET_PBF}" ]; then
  echo "[landuse-import] ERROR: ${TARGET_PBF} missing — osm-prep should have produced it." >&2
  exit 1
fi

# Use libpq environment variables — these are honoured by both psql and
# osm2pgsql without needing per-tool CLI flags (osm2pgsql 1.x uses
# `--username`, 2.x uses `--user`, env vars work for both).
export PGHOST="${PG_HOST}"
export PGPORT="${PG_PORT}"
export PGUSER="${PG_USER}"
export PGPASSWORD="${PG_PASSWORD}"
export PGDATABASE="${PG_DATABASE}"

PSQL="psql -v ON_ERROR_STOP=1 -At"

# Migration must have run first; landuse_import_meta should exist. If not,
# wait/exit — the operator probably forgot to run the API's migrate:up.
if ! ${PSQL} -c "SELECT 1 FROM landuse_import_meta LIMIT 1" >/dev/null 2>&1; then
  if ${PSQL} -c "SELECT to_regclass('landuse_import_meta')" | grep -q landuse_import_meta; then
    : # table exists, just empty — proceed
  else
    echo "[landuse-import] ERROR: landuse_import_meta table not found — run pnpm --filter @gctp/db migrate:up first." >&2
    exit 1
  fi
fi

# Short-circuit: skip when the last import was of this same PBF and
# LANDUSE_FORCE_REIMPORT is not set. This keeps subsequent compose-ups fast.
# A different PBF (a region added or removed changes the merged file's name,
# ADR-0055) re-imports by itself, as OSRM rebuilds on a new PBF; a refresh of
# the same regions (ADR-0010) passes LANDUSE_FORCE_REIMPORT=1.
EXISTING_IMPORT=$(${PSQL} -c "SELECT imported_at FROM landuse_import_meta WHERE id=1" 2>/dev/null || true)
EXISTING_SOURCE=$(${PSQL} -c "SELECT source_file FROM landuse_import_meta WHERE id=1" 2>/dev/null || true)
if [ -n "${EXISTING_IMPORT}" ] && [ "${LANDUSE_FORCE_REIMPORT:-}" != "1" ]; then
  if [ "${EXISTING_SOURCE}" = "${TARGET_PBF}" ]; then
    echo "[landuse-import] landuse_import_meta already populated (${EXISTING_IMPORT}) — skipping."
    echo "[landuse-import] Set LANDUSE_FORCE_REIMPORT=1 to re-run from scratch."
    exit 0
  fi
  echo "[landuse-import] regions changed (last import: ${EXISTING_SOURCE:-unknown}) — re-importing."
fi

echo "[landuse-import] importing ${TARGET_PBF} into ${PG_DATABASE}@${PG_HOST}"

# Wipe the target tables BEFORE osm2pgsql runs — --slim --drop --create
# wants to own the tables and will DROP+CREATE them from the Lua
# definition, which our migrations also create. TRUNCATE is the safest
# neutral state: osm2pgsql sees existing (empty) tables and recreates
# them cleanly. parking_facilities is populated from the same Lua pass
# (ADR-0011); both tables refresh atomically.
${PSQL} -c "TRUNCATE landuse_polygons RESTART IDENTITY CASCADE;"
${PSQL} -c "TRUNCATE parking_facilities RESTART IDENTITY CASCADE;"
# car_roads (ADR-0012) refreshes in the same Lua pass. Guarded with
# to_regclass so this stays a no-op (not a hard ON_ERROR_STOP failure) if a
# stack somehow runs the import before the migration created the table —
# osm2pgsql's flex DROP+CREATE will materialise it from the Lua either way.
${PSQL} -c "DO \$\$ BEGIN IF to_regclass('car_roads') IS NOT NULL THEN TRUNCATE car_roads RESTART IDENTITY CASCADE; END IF; END \$\$;"

# Wipe any in-flight flat.bin from a previous failed import.
rm -f /var/lib/osm2pgsql/flat.bin

# Tuneable knobs (compose env, default values pick a memory-safe profile
# on the 16 GB host):
#   OSM2PGSQL_CACHE     — MB held in RAM for node-id → location lookups.
#                         Bumping from 256 → 1024 cuts disk I/O significantly
#                         (~25-40% faster). Costs ~+800 MB peak RSS.
#   OSM2PGSQL_PROCESSES — parallel workers for the processing phases.
#                         host has 4 physical / 8 logical cores; 4 is the
#                         memory-conservative default, 8 uses hyperthreads.
#   OSM2PGSQL_EXTRA     — free-form extra flags. Example: set to
#                         "--cache 4096 -O flex" and drop --slim from above
#                         (manual edit) for the fastest non-slim import.
OSM2PGSQL_CACHE="${OSM2PGSQL_CACHE:-256}"
OSM2PGSQL_PROCESSES="${OSM2PGSQL_PROCESSES:-4}"

# --flat-nodes is a planet-scale optimisation: it allocates a node-index file
# sized by the GLOBAL max OSM node id (~90+ GB), NOT by this extract. On a
# constrained disk a regional import fails mid-node-processing with
# "Could not resize file: Not enough space on filesystem". Default on (fast on
# a roomy host); set OSM2PGSQL_FLAT_NODES=0 on small-disk hosts to keep node
# locations in the Postgres slim middle table instead (a few GB for a region).
OSM2PGSQL_FLAT_NODES="${OSM2PGSQL_FLAT_NODES:-1}"
case "${OSM2PGSQL_FLAT_NODES}" in
  0 | false | no | off)
    FLAT_NODES_ARGS=""
    echo "[landuse-import] flat-nodes: OFF (node locations in Postgres slim table)"
    ;;
  *)
    FLAT_NODES_ARGS="--flat-nodes /var/lib/osm2pgsql/flat.bin"
    echo "[landuse-import] flat-nodes: ON (/var/lib/osm2pgsql/flat.bin)"
    ;;
esac

echo "[landuse-import] osm2pgsql tuning: cache=${OSM2PGSQL_CACHE}MB processes=${OSM2PGSQL_PROCESSES}${OSM2PGSQL_EXTRA:+ extra=${OSM2PGSQL_EXTRA}}"

# shellcheck disable=SC2086  # OSM2PGSQL_EXTRA + FLAT_NODES_ARGS are intentionally word-split.
osm2pgsql \
  --slim --drop \
  ${FLAT_NODES_ARGS} \
  --cache "${OSM2PGSQL_CACHE}" \
  --number-processes "${OSM2PGSQL_PROCESSES}" \
  --output=flex \
  --style /srv/osm-features.lua \
  ${OSM2PGSQL_EXTRA:-} \
  "${TARGET_PBF}"

# Capture the PBF's data timestamp for landuse_import_meta. osmium fileinfo
# is installed alongside osm2pgsql in the wiktorn-style images we base on.
PBF_TS=$(osmium fileinfo -e -g data.timestamp.last "${TARGET_PBF}" 2>/dev/null || echo '')

${PSQL} -c "
INSERT INTO landuse_import_meta (id, imported_at, pbf_timestamp, source_file)
VALUES (1, now(), $(if [ -n "${PBF_TS}" ]; then echo "'${PBF_TS}'"; else echo "NULL"; fi), '${TARGET_PBF}')
ON CONFLICT (id) DO UPDATE SET
  imported_at = EXCLUDED.imported_at,
  pbf_timestamp = EXCLUDED.pbf_timestamp,
  source_file = EXCLUDED.source_file,
  -- Reset replication state — a fresh import is a new baseline.
  replicated_at = NULL,
  replication_state = NULL;
"

LANDUSE_COUNT=$(${PSQL} -c "SELECT count(*) FROM landuse_polygons")
PARKING_COUNT=$(${PSQL} -c "SELECT count(*) FROM parking_facilities")
PLACE_COUNT=$(${PSQL} -c "SELECT count(*) FROM place_points")
PLACE_SIZE=$(${PSQL} -c "SELECT pg_size_pretty(pg_total_relation_size('place_points'))")
echo "[landuse-import] done — ${LANDUSE_COUNT} polygons in landuse_polygons, ${PARKING_COUNT} rows in parking_facilities, ${PLACE_COUNT} rows in place_points (${PLACE_SIZE})"
