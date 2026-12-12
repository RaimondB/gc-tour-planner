// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { PolicyFacts } from "@gctp/shared/privacy";

/**
 * Cookieless analytics enabled for this build (see cloudflare-analytics.ts).
 * The other deployment facts come from the API at runtime (GET /privacy/policy,
 * ADR-0045) so the policy shows the values that are actually enforced.
 */
export function analyticsEnabled(
  env: ImportMetaEnv = import.meta.env,
): boolean {
  return Boolean(
    env.VITE_CF_WEB_ANALYTICS_TOKEN && env.VITE_CF_WEB_ANALYTICS_TOKEN.trim(),
  );
}

/** Registration's human check (Cloudflare Turnstile) is enabled for this build. */
export function turnstileEnabled(
  env: ImportMetaEnv = import.meta.env,
): boolean {
  return Boolean(
    env.VITE_TURNSTILE_SITE_KEY && env.VITE_TURNSTILE_SITE_KEY.trim(),
  );
}

/** True when the details a policy must name are all present. */
export function operatorComplete(facts: PolicyFacts): boolean {
  return Boolean(facts.controller && facts.contact && facts.hosting);
}
