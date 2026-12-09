-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Pending device pairings (FR-D1, ADR-0043 §4 — the RFC 8628 device-code flow).
--
-- A device asks to pair and shows `user_code`; the signed-in user enters that
-- code on the Account page, which sets `approved_by` + `device_name`; the
-- device's next poll with its device code swaps the row for a device token and
-- the row is deleted. Rows live ~10 minutes (`expires_at`); expired rows are
-- removed whenever a new pairing starts.
--
-- Only hashes of the device code are stored (it is a bearer secret until
-- used). `user_code` is short and typed by a person, so it is stored as-is,
-- unique while pending, and guessing is bounded by its alphabet, the expiry
-- and the approve endpoint's rate limit.
--
-- Indexes: device_code_hash UNIQUE (poll lookup), user_code UNIQUE (approve
-- lookup), expires_at (cleanup).

-- Up Migration

CREATE TABLE device_pairings (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_code_hash  TEXT NOT NULL UNIQUE,
  user_code         TEXT NOT NULL UNIQUE,
  device_model      TEXT,
  expires_at        TIMESTAMPTZ NOT NULL,
  approved_by       UUID REFERENCES users(id) ON DELETE CASCADE,
  device_name       TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX device_pairings_expires_idx ON device_pairings (expires_at);

-- Down Migration

DROP TABLE IF EXISTS device_pairings;
