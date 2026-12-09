// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Deployment-specific facts for the privacy policy (FR-P13, ADR-0045). Set by
 * the operator as build-time env, never committed: this repository describes
 * the software, each deployment names who runs it.
 */
export interface PrivacyOperator {
  /** Who is responsible for this deployment (the controller). */
  controller: string | null;
  /** How to reach them about privacy (email or URL). */
  contact: string | null;
  /** Where the servers run (hosting / edge provider). */
  hosting: string | null;
  /** How long web-server and edge access logs are kept. */
  logRetention: string | null;
  /** How long backups are kept. */
  backupRetention: string | null;
  /** Cookieless analytics enabled (see cloudflare-analytics.ts). */
  analytics: boolean;
}

const val = (v: string | undefined): string | null =>
  v && v.trim() ? v.trim() : null;

export function privacyOperator(
  env: ImportMetaEnv = import.meta.env,
): PrivacyOperator {
  return {
    controller: val(env.VITE_PRIVACY_CONTROLLER),
    contact: val(env.VITE_PRIVACY_CONTACT),
    hosting: val(env.VITE_PRIVACY_HOSTING),
    logRetention: val(env.VITE_PRIVACY_LOG_RETENTION),
    backupRetention: val(env.VITE_PRIVACY_BACKUP_RETENTION),
    analytics: Boolean(val(env.VITE_CF_WEB_ANALYTICS_TOKEN)),
  };
}

/** True when the details a policy must name are all present. */
export function operatorComplete(op: PrivacyOperator): boolean {
  return Boolean(
    op.controller &&
      op.contact &&
      op.hosting &&
      op.logRetention &&
      op.backupRetention,
  );
}
