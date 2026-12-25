-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Whether Google has confirmed the account's email address (FR-P5b, ADR-0021
-- §5). The first Google sign-in to an account where it is FALSE resets the
-- earlier sign-in methods and sets it. Accounts without a password were made by
-- Google sign-in, so they are confirmed already (the local dev user, which
-- never signs in, is marked too).
-- No index: only read and written by user id or email.

-- Up Migration

ALTER TABLE users ADD COLUMN email_confirmed BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE users SET email_confirmed = TRUE WHERE password_hash IS NULL;

-- Down Migration

ALTER TABLE users DROP COLUMN IF EXISTS email_confirmed;
