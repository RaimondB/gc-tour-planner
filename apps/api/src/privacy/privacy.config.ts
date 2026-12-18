// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Provider } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Privacy } from "@gctp/shared";
import { AUTH_CONFIG, type AuthConfig } from "../auth/auth.config.js";
import { loadAdventureLabConfig } from "../sources/adventure-lab/al.config.js";
import { loadGarminSyncConfig } from "../garmin/garmin-sync.client.js";

export const PRIVACY_CONFIG = Symbol.for("@gctp/api/privacy/PRIVACY_CONFIG");

/**
 * The deployment's privacy facts (ADR-0045). Retention values are the single
 * source for both the published policy and their enforcement: the web
 * container prunes its logs with the same PRIVACY_LOG_RETENTION_DAYS, the
 * operator's backup jobs prune with PRIVACY_BACKUP_RETENTION_DAYS, and the
 * account-deletion journal is kept exactly that long.
 */
export interface PrivacyConfig {
  controller: string | null;
  contact: string | null;
  hosting: string | null;
  logRetentionDays: number;
  backupRetentionDays: number;
  /** Lab2Gpx host when Adventure Lab enrichment is on (it receives the user's GC GUID). */
  adventureLabsHost: string | null;
  /** "Continue with Google" is configured. */
  googleSignIn: boolean;
  /** A Garmin sync service is configured (FR-A6): it receives users' Garmin keys. */
  garminSync: boolean;
}

function text(raw: string | undefined): string | null {
  return raw && raw.trim() ? raw.trim() : null;
}

function days(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 3650) {
    throw new Error(
      `${name} must be a whole number of days between 1 and 3650 (got "${raw}")`,
    );
  }
  return n;
}

export function loadPrivacyConfig(
  config: ConfigService,
  auth?: Pick<AuthConfig, "google">,
): PrivacyConfig {
  // Same loader the enrichment itself uses, so the policy names what it calls.
  const labs = loadAdventureLabConfig(config);
  return {
    adventureLabsHost: labs.enabled ? new URL(labs.apiBaseUrl).host : null,
    googleSignIn: auth?.google != null,
    garminSync: (() => {
      const sync = loadGarminSyncConfig(config);
      return sync.url !== null && sync.token !== null;
    })(),
    controller: text(config.get<string>("PRIVACY_CONTROLLER")),
    contact: text(config.get<string>("PRIVACY_CONTACT")),
    hosting: text(config.get<string>("PRIVACY_HOSTING")),
    logRetentionDays: days(
      "PRIVACY_LOG_RETENTION_DAYS",
      config.get<string>("PRIVACY_LOG_RETENTION_DAYS"),
      Privacy.DEFAULT_LOG_RETENTION_DAYS,
    ),
    backupRetentionDays: days(
      "PRIVACY_BACKUP_RETENTION_DAYS",
      config.get<string>("PRIVACY_BACKUP_RETENTION_DAYS"),
      Privacy.DEFAULT_BACKUP_RETENTION_DAYS,
    ),
  };
}

export const privacyConfigProvider: Provider = {
  provide: PRIVACY_CONFIG,
  inject: [ConfigService, AUTH_CONFIG],
  useFactory: (config: ConfigService, auth: AuthConfig) =>
    loadPrivacyConfig(config, auth),
};
