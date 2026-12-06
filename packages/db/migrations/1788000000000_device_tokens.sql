-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Per-device bearer tokens for the Garmin companion app (FR-D1, ADR-0043 §4).
--
-- The token itself is never stored: `token_hash` is the SHA-256 of a 256-bit
-- random token (a verifier, like a password hash — high-entropy input, so a
-- fast hash suffices). A device is revoked by setting `revoked_at`; the row is
-- kept so the Account page can show when it was last used.
--
-- Indexes:
--   * token_hash UNIQUE — the guard's lookup on every device request.
--   * (user_id) WHERE revoked_at IS NULL — the Account page's device list.

-- Up Migration

CREATE TABLE device_tokens (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  token_hash    TEXT NOT NULL UNIQUE,
  scopes        TEXT[] NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at  TIMESTAMPTZ,
  revoked_at    TIMESTAMPTZ
);

CREATE INDEX device_tokens_user_active_idx
  ON device_tokens (user_id) WHERE revoked_at IS NULL;

-- Down Migration

DROP TABLE IF EXISTS device_tokens;
