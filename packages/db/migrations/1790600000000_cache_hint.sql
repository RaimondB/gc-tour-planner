-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- The cache's hint as a pocket query exports it (`<groundspeak:encoded_hints>`,
-- plain text despite the name; geocaching.com only shows it ROT13-encoded).
-- NULL = no hint, or never imported with one: an import whose file carries the
-- element sets it (NULL when empty), a file without it leaves it as it was.
-- Existing rows are filled by the next import, or at once from the stored
-- uploads by `node dist/scripts/backfill-hints.js` (apps/api), which sets only
-- this column. Read by id only (the device cache file, FR-D2.6): no index.

ALTER TABLE caches ADD COLUMN hint text;
