// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from "zod";
import { isCommonPassword } from "./common-passwords.js";

export * from "./common-passwords.js";

/**
 * NIST SP 800-63B-aligned password policy (FR-P5):
 *   - minimum 10 characters,
 *   - accept long passphrases (up to 128 chars),
 *   - NO composition rules (no forced upper/lower/digit/symbol mix),
 *   - reject common / breached values (see common-passwords.ts).
 *
 * The 128-char ceiling is a denial-of-service guard for argon2 (hashing an
 * unbounded string is expensive), not a complexity rule — the spec asks us to
 * "accept ≥ 128", which we honour by allowing exactly up to 128.
 */
export const Password = z
  .string()
  .min(10, "Password must be at least 10 characters")
  .max(128, "Password must be at most 128 characters")
  .refine((p) => !isCommonPassword(p), {
    message: "Password is too common — choose a less predictable one",
  });

/** Display name: required, trimmed, 1–80 chars. */
export const DisplayName = z
  .string()
  .trim()
  .min(1, "Display name is required")
  .max(80, "Display name must be at most 80 characters");

export const RegisterInput = z.object({
  email: z.email().max(254),
  password: Password,
  displayName: DisplayName,
});
export type RegisterInput = z.infer<typeof RegisterInput>;

export const LoginInput = z.object({
  email: z.email().max(254),
  // Login validates against the stored hash, not the policy — accept any
  // non-empty string so a tightened policy never locks out existing users.
  password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof LoginInput>;

/**
 * Set or change the signed-in user's password (FR-P5a). `currentPassword` is
 * required by the server only when the account already has one (an OAuth-only
 * account — e.g. a Google sign-up — can set its first password without it).
 * The new password follows the full {@link Password} policy.
 */
export const SetPasswordInput = z.object({
  currentPassword: z.string().min(1).max(128).optional(),
  newPassword: Password,
});
export type SetPasswordInput = z.infer<typeof SetPasswordInput>;

/**
 * Query parameter the API adds to the address it returns to after a Google
 * sign-in that reset the account's earlier sign-in methods (FR-P5b).
 */
export const GOOGLE_LINKED_PARAM = "google_linked";

/**
 * The authenticated principal as exposed on the wire (`GET /auth/me`) and as
 * resolved by the API's `@CurrentUser()` decorator. Structurally identical to
 * the API-side `AuthUser` interface — kept here as the single shared contract.
 */
export const AuthUser = z.object({
  id: z.guid(),
  email: z.string(),
  displayName: z.string(),
  /** Admin role (FR-P12). Gates `/admin/*` and the bull-board queue dashboard. */
  isAdmin: z.boolean(),
});
export type AuthUser = z.infer<typeof AuthUser>;

/**
 * Editable per-user profile settings (FR-I19). Today just the public Geocaching
 * account GUID that Lab2Gpx accepts as `userGuid` to return Adventure Lab
 * completion. Kept out of {@link AuthUser}/the session (which is identity only)
 * — it's a stored setting read fresh from the DB, so updating it is never stale.
 */
/**
 * Which finds count as "found" everywhere in GCTP (ADR-0057): `gctp` = every
 * find, including caches marked found in the app; `official` = only
 * geocaching.com finds (My Finds import) and Adventure Lab completion.
 */
export const FoundSource = z.enum(["gctp", "official"]);
export type FoundSource = z.infer<typeof FoundSource>;

export const ProfileResponse = z.object({
  /** Public GC account GUID (UUID form), or null when the user hasn't set one. */
  gcUserGuid: z.string().nullable(),
  /** Which finds count as found (ADR-0057). Defaults for an older API. */
  foundSource: FoundSource.default("gctp"),
});
export type ProfileResponse = z.infer<typeof ProfileResponse>;

/**
 * Update the signed-in user's profile. `gcUserGuid` is trimmed; an empty string
 * clears it (→ null). A non-empty value must be a Geocaching account GUID (the
 * UUID that appears in the user's profile URL), lower-cased for consistency.
 */
export const UpdateProfileInput = z.object({
  /** Omitted = unchanged. */
  gcUserGuid: z
    .string()
    .trim()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v.toLowerCase() : null))
    .refine(
      (v) =>
        v === null ||
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
          v,
        ),
      { message: "Must be a Geocaching account GUID (UUID form), or empty" },
    )
    .optional(),
  /** Which finds count as found (ADR-0057). Omitted = unchanged. */
  foundSource: FoundSource.optional(),
});
export type UpdateProfileInput = z.infer<typeof UpdateProfileInput>;
