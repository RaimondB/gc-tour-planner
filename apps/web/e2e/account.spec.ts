// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, ownCalls, test, type Account } from "./account.js";

/** Guards the fixture itself (account.ts): without its checks nothing else fails. */

test("a test that lost its session fails (✘ is right)", async ({ context }) => {
  await context.clearCookies();
  // Must fail from here on, so by the fixture's check at the end. A failure
  // before this line counts as a normal one.
  test.fail();
});

test.describe("after a test", () => {
  let account: Account | undefined;

  test("its account is deleted", async ({
    account: own,
    playwright,
    baseURL,
  }) => {
    account = own;
    const { email, password } = own;
    // Without the test's session: signing in could end it.
    const api = await ownCalls(playwright, baseURL);
    const res = await api.post("/api/auth/login", {
      data: { email, password },
    });
    await api.dispose();
    expect(res.status(), "it can sign in until then").toBe(200);
  });

  // Runs after the fixture's own clean-up; a failure here fails the test above.
  test.afterAll(async ({ playwright, baseURL }) => {
    const { email, password } = account!;
    const api = await ownCalls(playwright, baseURL);
    const res = await api.post("/api/auth/login", {
      data: { email, password },
    });
    await api.dispose();
    expect(res.status(), "the account is gone").toBe(401);
  });
});
