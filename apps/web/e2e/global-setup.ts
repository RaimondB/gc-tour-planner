// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { request, type FullConfig } from "@playwright/test";
import { PRIVACY_VERSION } from "@gctp/shared/privacy";

/**
 * Baseline for every spec: the dev/e2e user has seen the current privacy
 * policy, so the one-time "policy changed" notice (FR-P13) doesn't float over
 * controls other specs click. privacy.smoke.spec.ts covers the policy itself.
 */
export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL ?? "http://localhost:5173";
  const ctx = await request.newContext({ baseURL });
  const res = await ctx.post("/api/privacy/seen", {
    data: { version: PRIVACY_VERSION },
  });
  if (!res.ok())
    throw new Error(
      `e2e setup: marking the privacy policy seen failed (${res.status()})`,
    );
  await ctx.dispose();
}
