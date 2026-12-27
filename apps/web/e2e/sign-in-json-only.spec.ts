// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, ownCalls, test } from "./account.js";

/**
 * Sign-in accepts only JSON (FR-P4). Here against the running API, because that
 * depends on how main.ts creates it; sign-in-requests.integration.spec covers
 * the other cases with an app of its own.
 */
test("sign-in accepts only JSON", async ({
  account,
  playwright,
  baseURL,
}) => {
  const { email, password } = account;
  const api = await ownCalls(playwright, baseURL);

  const form = await api.post("/api/auth/login", { form: { email, password } });
  expect(form.status()).toBe(400);
  expect(form.headers()["set-cookie"]).toBeUndefined();
  expect((await api.storageState()).cookies).toEqual([]);

  const json = await api.post("/api/auth/login", { data: { email, password } });
  expect(json.status()).toBe(200);
  await api.dispose();
});
