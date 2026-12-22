-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- The cache's hint as a pocket query exports it (`<groundspeak:encoded_hints>`,
-- plain text despite the name; geocaching.com only shows it ROT13-encoded).
-- NULL = no hint, or never imported with one: an import whose file carries the
-- element sets it (NULL when empty), a file without it leaves it as it was.
-- Existing rows are filled by re-importing, or by POST /admin/uploads/:id/reprocess
-- over the stored uploads. Read by id only (the device cache file, FR-D2.6):
-- no index.

ALTER TABLE caches ADD COLUMN hint text;
