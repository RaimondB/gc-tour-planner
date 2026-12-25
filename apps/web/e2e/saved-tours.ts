// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { test, type Page } from "@playwright/test";

/** Call the API with the page's session, but outside the page: also works when it is stuck. */
export async function apiOutsidePage<T>(
  page: Page,
  path: string,
  method = "GET",
  data?: unknown,
): Promise<T> {
  const csrf = (await page.context().cookies()).find((c) => c.name === "csrf");
  const res = await page.request.fetch(`/api${path}`, {
    method,
    data,
    headers: csrf ? { "X-CSRF-Token": decodeURIComponent(csrf.value) } : {},
  });
  if (!res.ok())
    throw new Error(`${path} → ${res.status()} ${await res.text()}`);
  return (res.status() === 204 ? null : await res.json()) as T;
}

export async function deleteTours(
  page: Page,
  isOurs: (name: string) => boolean,
): Promise<void> {
  const tours = await apiOutsidePage<{ id: string; name: string }[]>(
    page,
    "/tours",
  );
  for (const t of tours.filter((t) => isOurs(t.name)))
    await apiOutsidePage(page, `/tours/${t.id}`, "DELETE");
}

/**
 * Delete the tours a spec saves, after a failure or timeout too: a leftover tour
 * takes its caches out of cluster discovery, and fails other specs.
 */
export function deleteToursAfterEach(isOurs: (name: string) => boolean): void {
  test.afterEach(({ page }) => deleteTours(page, isOurs));
}
