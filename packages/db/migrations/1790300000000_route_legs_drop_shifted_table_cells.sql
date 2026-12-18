-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Until this release the walking precompute (and the planner's walking graph)
-- could save a /table cell against the wrong destination: a neighbour without
-- loaded coordinates was left out of the OSRM request, the row was still read
-- by the original positions, so later destinations got their neighbour's
-- distance and the last ones were saved as 'noroute'. The wrong rows can't be
-- told apart from the right ones, so every matrix cell goes; route_legs is a
-- derived cache and is rebuilt by the precompute and on demand by the planner.
--
-- Kept: source = 'route' rows (from /route, with geometry — never affected).
-- The walking precompute state goes too, so every cache reads as "missing"
-- and the admin "Retrigger stale" (POST /admin/precompute/retrigger-stale)
-- recomputes them all.
--
-- Indexes: none added; the DELETEs scan route_legs once each.

-- Up Migration

DELETE FROM route_legs WHERE source IN ('table', 'noroute');

DELETE FROM cache_precompute_state WHERE kind = 'walking';

-- Down Migration

-- Nothing to restore: the deleted rows were a cache with known-bad entries.
