-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Consent per purpose (FR-P14, ADR-0045), for features whose legal basis is
-- consent (first: stored walks, FR-A5). One row per grant: withdrawing sets
-- `withdrawn_at`, granting again inserts a new row, so the history stays.
-- A purpose is granted when a row with withdrawn_at IS NULL exists.
--
-- Index: (user_id, purpose) WHERE withdrawn_at IS NULL — the "is it granted"
-- lookup, and at most one active grant per user and purpose.

-- Up Migration

CREATE TABLE user_consents (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose         TEXT NOT NULL,
  policy_version  TEXT NOT NULL,
  granted_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  withdrawn_at    TIMESTAMPTZ
);

CREATE UNIQUE INDEX user_consents_active_uq
  ON user_consents (user_id, purpose) WHERE withdrawn_at IS NULL;

-- Down Migration

DROP TABLE IF EXISTS user_consents;
