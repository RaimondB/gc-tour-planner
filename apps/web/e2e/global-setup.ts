// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { request, type FullConfig } from "@playwright/test";

/**
 * `pnpm test:e2e` rebuilds the workspace packages first, and `pnpm dev`'s watcher
 * restarts the API when their output changes. Require it to stay up for a few
 * seconds, so the suite doesn't start inside that restart.
 */
export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL ?? "http://localhost:5173";
  const ctx = await request.newContext({ baseURL });
  let healthy = 0;
  for (let i = 0; i < 60; i++) {
    const ok = await ctx
      .get("/api/health")
      .then((res) => res.ok())
      .catch(() => false);
    healthy = ok ? healthy + 1 : 0;
    if (healthy === 4) return ctx.dispose();
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`e2e setup: no healthy API behind ${baseURL} after 60 s`);
}
