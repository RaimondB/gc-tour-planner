-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Requests to support a region (FR-R2, ADR-0054): a circle on the public
-- coverage map plus the email to tell once the region is supported. Personal
-- data given on consent, without an account (no FK to users): deleted after
-- that one email, after 24 months, by the withdraw link, or with an account of
-- the same email. The withdraw token is stored only as its SHA-256.
--   * GiST on center: requests inside or near a region (operator view).
--   * email: the per-email cap and dedupe on every request.
--   * created_at: the 24-month purge.

-- Up Migration

CREATE TABLE region_requests (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email            CITEXT NOT NULL,
  center           GEOGRAPHY(Point, 4326) NOT NULL,
  radius_m         INTEGER NOT NULL CHECK (radius_m BETWEEN 5000 AND 50000),
  withdraw_hash    TEXT NOT NULL UNIQUE,
  consent_version  TEXT NOT NULL,
  -- Share of the circle already covered when it was made (0–1): a request is
  -- ready for its one email once coverage has grown to ≥ 90% beyond this.
  covered_at_request REAL NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX region_requests_center_gix ON region_requests USING GIST (center);
CREATE INDEX region_requests_email_idx ON region_requests (email);
CREATE INDEX region_requests_created_at_idx ON region_requests (created_at);

-- Down Migration

DROP TABLE region_requests;
