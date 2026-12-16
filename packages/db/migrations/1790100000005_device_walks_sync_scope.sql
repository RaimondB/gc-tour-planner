-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Paired devices may ask GCTP to fetch the user's walks from Garmin now
-- (FR-D3, scope `device:walks:sync`). New pairings get the scope; this grants
-- it to the devices already paired, so a watch needn't be paired again. The
-- sync only imports the user's own walks, from a Garmin connection and with a
-- walks consent the user gave in GCTP.
--
-- Indexes: none — a one-off update of the (small) device_tokens table.

-- Up Migration

UPDATE device_tokens
   SET scopes = array_append(scopes, 'device:walks:sync')
 WHERE revoked_at IS NULL
   AND NOT ('device:walks:sync' = ANY (scopes));

-- Down Migration

UPDATE device_tokens
   SET scopes = array_remove(scopes, 'device:walks:sync');
