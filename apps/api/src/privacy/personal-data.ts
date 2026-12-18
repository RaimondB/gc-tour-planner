// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Every table that holds a user's personal data, for "download my data"
 * (FR-P16) and the account-deletion check (FR-P15). `privacy.integration.spec`
 * compares this list with the database's foreign keys to `users`, so a new
 * table holding user data can't be left out silently.
 */
export interface PersonalDataTable {
  table: string;
  /** Column holding the user id, or a join through a parent table. */
  owner:
    | { column: string }
    | { via: string; parentTable: string; parentOwner: string }
    /** No account link: rows given with the account's email (no FK to users). */
    | { email: string };
  /** Columns never exported: secrets (hashes) and bulky binaries. */
  omit?: string[];
}

export const PERSONAL_DATA: readonly PersonalDataTable[] = [
  { table: "users", owner: { column: "id" }, omit: ["password_hash"] },
  { table: "user_consents", owner: { column: "user_id" } },
  { table: "gpx_uploads", owner: { column: "owner_id" } },
  { table: "caches", owner: { column: "owner_id" } },
  {
    table: "cache_attributes",
    owner: { via: "cache_id", parentTable: "caches", parentOwner: "owner_id" },
  },
  {
    table: "additional_waypoints",
    owner: { via: "cache_id", parentTable: "caches", parentOwner: "owner_id" },
  },
  { table: "cache_finds", owner: { column: "user_id" } },
  { table: "tours", owner: { column: "owner_id" }, omit: ["preview_image"] },
  { table: "activities", owner: { column: "owner_id" } },
  { table: "dismissed_walks", owner: { column: "owner_id" } },
  { table: "route_profiles", owner: { column: "owner_id" } },
  { table: "landuse_profiles", owner: { column: "owner_id" } },
  { table: "adventure_lab_sync_areas", owner: { column: "owner_id" } },
  {
    table: "device_tokens",
    owner: { column: "user_id" },
    omit: ["token_hash"],
  },
  // Region requests (FR-R2) are made without an account; those given with the
  // account's email are the user's: exported, and deleted with the account.
  {
    table: "region_requests",
    owner: { email: "email" },
    omit: ["withdraw_hash"],
  },
];

/**
 * Tables with a foreign key to `users` that are deliberately NOT exported,
 * with the reason. They are still deleted with the account (cascade).
 */
export const NOT_EXPORTED: Readonly<Record<string, string>> = {
  device_pairings:
    "transient: a pairing lives ≤ 10 minutes and holds only a hashed device code",
};
