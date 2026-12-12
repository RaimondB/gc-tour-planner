-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Account-deletion journal (FR-P15, ADR-0045). Backups keep a deleted account
-- until they age out (PRIVACY_BACKUP_RETENTION_DAYS); if a backup is ever
-- restored, the operator's restore procedure deletes every account listed
-- here again, so a restore can't bring a deleted account back.
--
-- Only the id of the deleted user and when — nothing that identifies a person
-- once the account itself is gone. Rows are pruned once older than the backup
-- retention (no backup can still hold that account). No FK: the user is gone.
-- Index: the primary key (lookups by id); deleted_at for the prune.

-- Up Migration

CREATE TABLE account_deletions (
  user_id     UUID PRIMARY KEY,
  deleted_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX account_deletions_deleted_at_idx ON account_deletions (deleted_at);

-- Down Migration

DROP TABLE IF EXISTS account_deletions;
