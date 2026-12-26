// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Privacy policy version, per-purpose consent and account-deletion wire shapes
// (FR-P13–FR-P16, ADR-0045).

import { z } from "zod";

/**
 * Version of the privacy policy at /privacy — its date, with `.N` for a
 * second change on the same day. Bump it in the same PR as any change to what
 * personal data is stored or why (FR-P13); signed-in users whose
 * `privacyVersionSeen` differs get a one-time notice.
 */
export const PRIVACY_VERSION = "2026-12-26.2";

/** Purposes whose legal basis is consent (FR-P14). */
export const ConsentPurpose = z.enum(["walks"]);
export type ConsentPurpose = z.infer<typeof ConsentPurpose>;

export const ConsentState = z.object({
  purpose: ConsentPurpose,
  granted: z.boolean(),
  /** Policy version the current grant was given under; null when not granted. */
  policyVersion: z.string().nullable(),
  grantedAt: z.string().nullable(),
});
export type ConsentState = z.infer<typeof ConsentState>;

export const ConsentList = z.array(ConsentState);
export type ConsentList = z.infer<typeof ConsentList>;

export const MarkSeenInput = z.object({ version: z.string().min(1).max(20) });
export type MarkSeenInput = z.infer<typeof MarkSeenInput>;

/**
 * Delete-my-account confirmation (FR-P15): the account email typed again, and
 * the password for accounts that have one.
 */
export const DeleteAccountInput = z.object({
  email: z.string().trim().min(3).max(320),
  password: z.string().max(1024).optional(),
});
export type DeleteAccountInput = z.infer<typeof DeleteAccountInput>;

/**
 * The deployment's privacy facts, served by the API (`GET /privacy/policy`,
 * public) from its environment — the same values that drive log and backup
 * retention, so the policy shows what is enforced (ADR-0045). Text fields are
 * null when the operator hasn't set them.
 */
export const PolicyFacts = z.object({
  version: z.string(),
  controller: z.string().nullable(),
  contact: z.string().nullable(),
  hosting: z.string().nullable(),
  logRetentionDays: z.number().int().positive(),
  backupRetentionDays: z.number().int().positive(),
  /**
   * Outside services the server talks to on the user's behalf, from the live
   * configuration (so the policy only lists what this deployment uses).
   */
  services: z.object({
    /** Host of the Adventure Lab source (Lab2Gpx) when enrichment is enabled. */
    adventureLabs: z.string().nullable(),
    /** "Continue with Google" is configured. */
    googleSignIn: z.boolean(),
    /** Walks can be imported from Garmin Connect through a sync service (FR-A6). */
    garminSync: z.boolean(),
  }),
});
export type PolicyFacts = z.infer<typeof PolicyFacts>;

/** A session ends after this long without use (FR-P7). The API enforces both
 * and the policy names them; no deployment sets them. */
export const SESSION_IDLE_DAYS = 30;
/** And at the latest this long after the sign-in; its cookies stay as long. */
export const SESSION_MAX_DAYS = 180;

/** Defaults when the deployment doesn't set them (also the compose defaults). */
export const DEFAULT_LOG_RETENTION_DAYS = 30;
export const DEFAULT_BACKUP_RETENTION_DAYS = 90;
