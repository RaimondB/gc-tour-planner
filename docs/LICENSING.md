# Licensing

This project is licensed under **GPL-3.0-or-later** ([LICENSE](../LICENSE)). This file documents what that means in practice for dependencies, data sources, and assets.

Architectural rationale: [ADR-0003](adr/0003-license-gplv3.md).

## 1. Why GPLv3

The user (project owner) chose GPLv3 deliberately to keep downstream derivatives open. A more permissive license (MIT/Apache-2.0) was considered and rejected — the project relies on several copyleft data sources (notably OSM ODbL) and on the GPLv3 ecosystem (PostGIS GPL-2.0+), and the owner wants modifications to stay public.

## 2. Hard compatibility rules

These are not suggestions. CI doesn't enforce them for dependencies yet, so check those by hand ([§5](#5-audit-hook)).

### 2.1 Runtime dependencies

Every direct and transitive runtime dependency must be **GPLv3-compatible**. Acceptable: GPL-2.0+ / GPL-3.0+ / LGPL / MPL-2.0 (unless marked "Incompatible With Secondary Licenses") / Apache-2.0 / MIT / BSD / ISC / Unlicense / CC0. **Not acceptable**: SSPL, RSAL, Commons Clause, Confluent Community License, BUSL (until conversion), CC-BY-NC, anything proprietary.

Check the license of every new or upgraded dependency by hand, including the transitive ones it brings in: CI's license-checker step doesn't inspect dependencies yet ([§5](#5-audit-hook)). Adding a dep with an unknown license requires either an ADR explaining why it's compatible or replacing the dep.

### 2.2 Build-only and dev dependencies

Same rules — even build tools must be GPL-compatible because the project's build output is GPLv3.

### 2.3 Source-file headers

Every TypeScript / JavaScript / SQL source file in `apps/` and `packages/` gets a GPLv3 header:

```
// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
```

(Configuration files, ADRs, READMEs, and migrations are exempt; the repo LICENSE covers them.)

## 3. Specific decisions

### 3.1 Valkey, not Redis

Redis 7.4+ ships under SSPL/RSAL, which **is not GPL-compatible**. The project uses **Valkey** (BSD-3-Clause), the Linux Foundation fork. See [ADR-0004](adr/0004-valkey-over-redis.md).

### 3.2 No Groundspeak attribute icons

Groundspeak's attribute icons (the round badge images) are copyrighted by Groundspeak and not redistributable. The web UI uses **Material Symbols** (Apache-2.0) or text chips instead. Never check Groundspeak icons into this repo.

### 3.3 OpenStreetMap data (ODbL)

OSM data is licensed under **ODbL 1.0**. ODbL is compatible with GPLv3 for our use (we consume the data, not relicense it). Obligations we comply with:

- **Attribution on every map view**: "© OpenStreetMap contributors". Implemented as a permanent MapLibre attribution control.
- **Attribution page** at `/attribution` listing: OpenStreetMap (ODbL), osm2pgsql (GPL-2.0+), OSRM (BSD-2-Clause), MapLibre GL JS (BSD-3-Clause), the chosen tile provider.
- **Share-alike for derived databases**: `osm_landuse` rows are an ODbL-derived database. If we ever publish that table as a dataset, it must be released under ODbL. We currently only serve query results, which is allowed without relicensing.

### 3.4 Geocaching.com / Groundspeak data

Cache data on geocaching.com is **proprietary to Groundspeak**. This project does **not** ingest, store, or redistribute Groundspeak data centrally. Two pathways exist for the user to bring data in:

- **GPX uploads** (MVP). The user supplies their own Pocket Query GPX. Stored rows are **per-owner row-level isolated** — never exposed across users.
- **GC.com partner API adapter** (M8, feature-flagged off). When/if Groundspeak grants partner access, the adapter uses a single shared partner key from env, respects rate limits + caching rules per partner agreement, and stays subject to Groundspeak ToS. The project does **not** store per-user Groundspeak credentials.

If the project is forked and deployed, the operator is responsible for their own Groundspeak ToS compliance. This file is informational, not a license grant for Groundspeak data.

### 3.5 OKAPI (OpenCaching)

Various OKAPI nodes (oc.de, oc.pl, oc.nl, etc.) expose cache data under varying terms (typically CC-BY-SA-3.0 or compatible). The OKAPI adapter (M7) will:

- Record the source node id (`source='okapi:de'`, etc.) so attribution can be rendered correctly.
- Honor each node's `consumer_key` requirement (env-injected, no per-user keys).

Per-node license metadata is documented in the OKAPI source adapter README (to be added in M7).

### 3.6 OSRM and routed network data

OSRM is **BSD-2-Clause** — compatible. The OSM extract OSRM is preprocessed from is ODbL — see §3.3 above.

### 3.9 osm2pgsql import + osmium-tool (GPL-2.0+) — ADR-0009

We import landuse polygons from a Geofabrik PBF into the project's
Postgres via [osm2pgsql](https://github.com/osm2pgsql-dev/osm2pgsql)
(GPL-2.0+) and [osmium-tool](https://github.com/osmcode/osmium-tool)
(GPL-3.0+) — both run in the one-shot `osm2pgsql-import` compose
service ([infra/osm2pgsql/Dockerfile](../infra/osm2pgsql/Dockerfile)). See
[ADR-0009](adr/0009-osm2pgsql-replaces-overpass.md) for the why; this
section covers the licensing posture.

GPL-2.0+ and GPL-3.0+ are both GPLv3-compatible:

- We invoke them as **separate processes** from a one-shot container — no
  static or dynamic linking from our TypeScript code. The interface is
  the command line + the resulting Postgres tables.
- We don't modify osm2pgsql or osmium. If we ever fork either to patch
  upstream behaviour (rather than configure via Lua), those patches MUST
  ship under the same license as the modified project (GPL-2.0+ /
  GPL-3.0+).
- The Lua filter [infra/osm2pgsql/osm-features.lua](../infra/osm2pgsql/osm-features.lua)
  is our own code under GPL-3.0-or-later; it's consumed by osm2pgsql as
  configuration data, not linked.

Previous setup (Overpass sidecar, AGPL-3.0 via wiktorn/overpass-api) was
documented here under ADR-0008 and is **superseded** by ADR-0009. The
AGPL §13 network-clause concerns from that note no longer apply because
no AGPL code runs at request time anymore.

The license-checker (`pnpm licenses:check`) inspects only the root
package today: not the Node.js dependencies, and not osm2pgsql or osmium-tool.
The audit trail lives in this file and in ADR-0009.

### 3.7 Tile sources

The default tile source is **TBD** and will be documented here once chosen. Constraints:

- Compatible with our usage scale.
- ODbL attribution displayed.
- Reasonable terms for an open-source project.

Candidates considered: MapTiler (free tier with attribution), Stadia Maps, Stamen, self-hosted via openmaptiles. Self-hosted is the long-term answer; a free tier with attribution is the MVP path.

**The map a user saves for offline use** comes from [OpenFreeMap](https://openfreemap.org) ([ADR-0061](adr/0061-saved-map-for-offline-use.md)). Its [terms](https://openfreemap.org/tos/) allow that within limits, which the app keeps to: at most 3,000 tiles and 50 MB per map, 4 requests at a time, each download started by the user. The map shows "OpenFreeMap © OpenMapTiles Data from OpenStreetMap". Its style (`features/saved-map/saved-map-layers.json`) and symbols (`public/map-symbols/`) are changed copies of OpenFreeMap's Liberty style; the licence and the changes are in the `LICENSE.txt` beside the symbols.

### 3.8 Fonts and icons

- **Material Symbols** (Apache-2.0) — primary icon set.
- **Inter** font (OFL 1.1) — UI font.
- No icon or font sourced from a proprietary tracker (Font Awesome Pro, Stripe, etc.).

### 3.10 Auth dependencies (M6)

M6 adds authentication; every new runtime dep is GPLv3-compatible (vet by hand at install time, see [§5](#5-audit-hook)):

- **argon2** (MIT) — password hashing. _(shipped M6-α)_
- **jose** (MIT) — Google `id_token` verification. _(shipped M6-α)_
- **@nestjs/throttler** (MIT) — login rate limiting. _(shipped M6-α)_
- **cookie-parser** (MIT) and **helmet** (MIT) — cookie handling + security headers. _(shipped M6-α)_
- **ioredis** (MIT) — Valkey client for sessions, the login limiter, and the throttler storage. _(shipped M6-α)_
- **@tanstack/react-router** (MIT) — web routing for public vs. protected views. _(M6-β)_
- **Google OAuth library** — none added. M6-α implements the authorization-code flow directly with `jose` + native `fetch` (the most minimal GPLv3-compatible surface), so neither `openid-client` nor `passport-google-oauth20` is a dependency. Revisit only if the flow grows beyond what `jose` covers.

See [design/auth-and-sharing.md](design/auth-and-sharing.md) and [ADR-0021](adr/0021-auth-and-session-strategy.md).

## 4. Contributor expectations

By contributing a PR you agree your contribution is licensed under GPL-3.0-or-later. We don't require a CLA. See [CONTRIBUTING.md](../CONTRIBUTING.md).

## 5. Audit hook

The `licenses` job in `.github/workflows/ci.yml` runs `pnpm licenses:check`: license-checker with a list of disallowed licenses (the exact command is in the root `package.json`).

**It inspects only the root package, not the direct or transitive dependencies.** A green check says nothing about them. Until that is fixed, whoever adds or upgrades a dependency checks the licenses by hand against [§2.1](#21-runtime-dependencies).

If you find an incompatible license, or if the check fails, **don't skip it**. Either replace the offending dep, or open an ADR documenting why it's actually compatible (the license-checker is occasionally wrong about SPDX identifiers).

## 6. Quick reference

| Item              | License                       | Action                                                          |
| ----------------- | ----------------------------- | --------------------------------------------------------------- |
| This project      | GPL-3.0-or-later              | LICENSE at repo root, header on every source file               |
| OSM data          | ODbL 1.0                      | Map attribution + `/attribution` page                           |
| OSRM              | BSD-2-Clause                  | Listed on `/attribution`                                        |
| osm2pgsql         | GPL-2.0+                      | One-shot import + replication sidecar (§3.9, ADR-0009)          |
| osmium-tool       | GPL-3.0+                      | Same container as osm2pgsql, used for PBF metadata reads (§3.9) |
| MapLibre GL JS    | BSD-3-Clause                  | Listed on `/attribution`                                        |
| Valkey            | BSD-3-Clause                  | Use instead of Redis                                            |
| PostGIS           | GPL-2.0+                      | Compatible                                                      |
| Postgres          | PostgreSQL License (MIT-like) | Compatible                                                      |
| Material Symbols  | Apache-2.0                    | Icons                                                           |
| Inter font        | OFL 1.1                       | UI font                                                         |
| Groundspeak data  | Proprietary                   | User-uploaded only, per-owner isolated                          |
| Groundspeak icons | Proprietary                   | **Never bundled**                                               |
| argon2 / jose     | MIT                           | M6 auth: password hashing + Google `id_token` checks (§3.10)   |
| @nestjs/throttler | MIT                           | M6 auth: login rate limiting (§3.10)                            |
| h3-js             | Apache-2.0                    | Data-age map: H3 hexagon binning in the API (ADR-0049)          |
| @tanstack/react-router | MIT                      | M6 web routing: public vs. protected views (§3.10)             |
| @axe-core/playwright, axe-core | MPL-2.0         | Test-only accessibility checks; never shipped. MPL-2.0 is GPLv3-compatible (its §3.3) |
| Google OAuth lib  | MIT (openid-client / passport-google-oauth20) | M6 auth: confirm final choice (§3.10)             |
