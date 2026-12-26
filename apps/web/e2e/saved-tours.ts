// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from "@playwright/test";

/** What a request outside the page needs to change something for its session. */
export async function csrfHeader(page: Page): Promise<Record<string, string>> {
  const csrf = (await page.context().cookies()).find((c) => c.name === "csrf");
  return csrf ? { "X-CSRF-Token": decodeURIComponent(csrf.value) } : {};
}

/** Call the API with the page's session, but outside the page: also works when it is stuck. */
export async function apiOutsidePage<T>(
  page: Page,
  path: string,
  method = "GET",
  data?: unknown,
): Promise<T> {
  const res = await page.request.fetch(`/api${path}`, {
    method,
    data,
    headers: await csrfHeader(page),
  });
  if (!res.ok())
    throw new Error(`${path} → ${res.status()} ${await res.text()}`);
  return (res.status() === 204 ? null : await res.json()) as T;
}
